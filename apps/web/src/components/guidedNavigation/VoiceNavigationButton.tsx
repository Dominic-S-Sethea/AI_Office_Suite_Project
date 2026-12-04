import { useCallback, useEffect, useRef, useState } from "react";
import "./GuidedNavigation.css";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstanceLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface VoiceNavigationButtonProps {
  onTranscript: (transcript: string, isFinal: boolean) => void;
  language?: "en-US" | "km-KH";
}

function MicGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}

export function VoiceNavigationButton({
  onTranscript,
  language = "en-US",
}: VoiceNavigationButtonProps) {
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore stop error on unmount
      }
    };
  }, []);

  const handleToggleVoice = useCallback(() => {
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore stop error
      }
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setNotice(
        "Voice search is not supported in this browser. Type your English or ខ្មែរ query in the search box.",
      );
      return;
    }

    try {
      const recognition = new Ctor();
      recognitionRef.current = recognition;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = language;
      setNotice(
        "Listening... Speech recognition runs locally in your browser; audio is not uploaded.",
      );
      setListening(true);

      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        const len = event.results.length;
        if (len === 0) return;
        const latest = event.results[len - 1];
        const text = latest?.[0]?.transcript?.trim() ?? "";
        if (text) {
          onTranscript(text, Boolean(latest?.isFinal));
        }
      };

      recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
        setListening(false);
        setNotice(
          event.error === "not-allowed"
            ? "Microphone permission was denied. You can continue typing your search query."
            : "Voice recognition could not complete. Try typing your search query.",
        );
      };

      recognition.onend = () => {
        setListening(false);
      };

      recognition.start();
    } catch {
      setListening(false);
      setNotice("Voice recognition could not start in this browser.");
    }
  }, [language, listening, onTranscript]);

  return (
    <div className="pm-guided-voice-wrap">
      <button
        type="button"
        data-testid="guided-voice-button"
        className={`pm-guided-btn${listening ? " is-active" : ""}`}
        aria-pressed={listening}
        aria-label={listening ? "Stop voice navigation" : "Voice search"}
        title="Ask where a studio or setting is by voice"
        onClick={handleToggleVoice}
      >
        <MicGlyph />
        <span>{listening ? "Listening... (Stop)" : "Voice Guide"}</span>
      </button>

      {notice ? (
        <small
          data-testid="guided-voice-notice"
          role="status"
          className="pm-guided-voice-notice"
        >
          {notice}
        </small>
      ) : null}
    </div>
  );
}
