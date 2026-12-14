/**
 * voice_state.js — Phase 2
 *
 * Tracks Nova's voice state (idle | listening | thinking | speaking)
 * and broadcasts it to any page that includes this file.
 *
 * HOW IT WORKS
 * ─────────────
 * script.js defines the real voice/chat functions. This module runs
 * AFTER script.js and wraps those functions non-destructively: every
 * wrapper calls the original first, then updates state. Nothing inside
 * script.js is modified.
 *
 * STATE MACHINE
 * ─────────────
 *   idle
 *     → listening   when recognition.onstart fires   (startListening wrapper)
 *   listening
 *     → thinking    when recognition ends and a msg   (stopListening wrapper +
 *                   is submitted (isWaitingForBot)      showThinking wrapper)
 *     → idle        if recognition ends with no input (stopListening wrapper)
 *   thinking
 *     → speaking    when speak() is called            (speak wrapper)
 *     → idle        when hideThinking() called (err)  (hideThinking wrapper)
 *   speaking
 *     → idle        when utterance ends/errors        (speak wrapper onend/onerror)
 *
 * BROADCAST
 * ─────────
 * Every state change calls window.novaVoiceState.set(state) which:
 *   1. Stores the state string in novaVoiceState.current
 *   2. Sets data-voice-state="<state>" on document.documentElement
 *   3. Dispatches CustomEvent 'nova:voicestate' on window so any page can listen
 *
 * CONSUMERS (command_center.html)
 * ────────────────────────────────
 * The CC page listens to 'nova:voicestate' and updates the central
 * visualizer + status label. It does NOT poll — it only reacts to events.
 */

'use strict';

(function installVoiceStateModule() {

  // ── Public API ──────────────────────────────────────────────
  window.novaVoiceState = {
    current: 'idle',

    /**
     * Transition to a new state.
     * Safe to call with the current state (no-op except for event).
     */
    set(newState) {
      this.current = newState;
      // 1. data attribute on <html> for CSS state-based styling
      document.documentElement.setAttribute('data-voice-state', newState);
      // 2. CustomEvent for JS listeners (command_center.html)
      window.dispatchEvent(new CustomEvent('nova:voicestate', {
        detail: { state: newState },
        bubbles: false,
      }));
    },
  };

  // Set initial state
  window.novaVoiceState.set('idle');

  // ── Wait until script.js functions are available ─────────────
  // script.js runs synchronously before this file, so by the time
  // the browser executes this IIFE all functions are defined. But we
  // guard with typeof anyway in case the load order ever changes.

  function _wrap(fnName, before, after) {
    if (typeof window[fnName] !== 'function') return;
    const original = window[fnName];
    window[fnName] = function (...args) {
      if (before) before(...args);
      const result = original.apply(this, args);
      if (after) after(result, ...args);
      return result;
    };
  }

  // ── 1. startListening → idle → listening ─────────────────────
  // The original sets voiceBtn.listening inside recognition.onstart,
  // but we set state here (before recognition starts) so the visualizer
  // activates immediately when the button is pressed.
  _wrap('startListening', () => {
    window.novaVoiceState.set('listening');
  });

  // ── 2. stopListening → listening → thinking OR idle ──────────
  // After recognition ends, if isWaitingForBot is about to become true
  // (sendMessage() is called right after stopListening() in onresult),
  // the showThinking() wrapper below will transition to 'thinking'.
  // If no input was detected we go back to idle.
  _wrap('stopListening', () => {
    // Give sendMessage() 20 ms to call showThinking().
    // If it hasn't by then, we're truly idle.
    setTimeout(() => {
      if (window.novaVoiceState.current === 'listening') {
        window.novaVoiceState.set('idle');
      }
    }, 50);
  });

  // ── 3. showThinking → thinking ───────────────────────────────
  _wrap('showThinking', () => {
    window.novaVoiceState.set('thinking');
  });

  // ── 4. hideThinking → idle (error path) ──────────────────────
  // hideThinking() is called when an error occurs (not the normal path).
  // The normal path goes completeThinking → speak → speaking → idle.
  _wrap('hideThinking', () => {
    // Only reset to idle if we're not about to speak.
    // A small delay so speak() can fire first if it's coming.
    setTimeout(() => {
      if (window.novaVoiceState.current === 'thinking') {
        window.novaVoiceState.set('idle');
      }
    }, 80);
  });

  // ── 5. speak → speaking → idle ───────────────────────────────
  // The original speak() builds an utterance but doesn't expose its
  // onstart/onend. We wrap speak() to intercept the utterance after
  // speechSynthesis.speak() is called.
  //
  // Because speak() calls trySpeak() internally (which may defer to
  // voiceschanged), we can't get the utterance directly from the return
  // value. Instead we intercept speechSynthesis.speak itself — once,
  // per speak() call — by temporarily replacing it with a one-shot shim.

  if ('speechSynthesis' in window) {
    const _origSsSpeak = speechSynthesis.speak.bind(speechSynthesis);

    _wrap('speak', () => {
      // Install a one-shot shim on speechSynthesis.speak so the NEXT
      // utterance queued by this speak() call gets its onstart/onend hooked.
      const _origMethod = speechSynthesis.speak.bind(speechSynthesis);
      speechSynthesis.speak = function (utterance) {
        // Restore immediately — only intercept ONE utterance per speak() call
        speechSynthesis.speak = _origMethod;

        // Hook lifecycle events
        const _prevStart = utterance.onstart;
        utterance.onstart = (e) => {
          window.novaVoiceState.set('speaking');
          if (_prevStart) _prevStart.call(utterance, e);
        };

        const _prevEnd = utterance.onend;
        utterance.onend = (e) => {
          window.novaVoiceState.set('idle');
          if (_prevEnd) _prevEnd.call(utterance, e);
        };

        const _prevErr = utterance.onerror;
        utterance.onerror = (e) => {
          window.novaVoiceState.set('idle');
          if (_prevErr) _prevErr.call(utterance, e);
        };

        _origMethod(utterance);
      };
    });
  }

  // ── 6. Edge case: unlockInput without speak ───────────────────
  // If auto_speak is off (or TTS isn't available), speak() is a no-op
  // so we'd stay in 'thinking' forever. Guard by watching unlockInput().
  _wrap('unlockInput', () => {
    setTimeout(() => {
      if (window.novaVoiceState.current === 'thinking') {
        window.novaVoiceState.set('idle');
      }
    }, 150);
  });

  // ── 7. newChat / clearChat → idle ────────────────────────────
  // Reset state whenever the conversation is cleared.
  _wrap('newChat', () => {
    window.novaVoiceState.set('idle');
  });

})();
