import {
  SOUND_EVENT_CATALOG,
  SOUND_PACK_PRESETS,
  SOUND_PATCH_CATALOG,
  getSoundPlaybackStatus,
  previewSoundPatch,
  useTheme,
  type SoundPatchId,
} from "../../theme/ThemeProvider.tsx";

export interface SoundSettingsPanelProps {
  className?: string;
}

function VolumeSvg({ muted }: { muted: boolean }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      {muted ? (
        <>
          <line x1="23" y1="9" x2="17" y2="15" />
          <line x1="17" y1="9" x2="23" y2="15" />
        </>
      ) : (
        <>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </>
      )}
    </svg>
  );
}

export function SoundSettingsPanel({ className = "" }: SoundSettingsPanelProps) {
  const {
    sound,
    updateSoundSettings,
    updateSoundEvent,
    applySoundPack,
    resetSoundSettings,
    toggleMuteSounds,
  } = useTheme();

  const status = getSoundPlaybackStatus(sound);

  return (
    <div className={`pm-sound-panel ${className}`.trim()}>
      <div className="pm-resolution-detected">
        <div className="pm-color-picker-row">
          <VolumeSvg muted={!status.active} />
          <strong>Audio Feedback Engine:</strong>
          <span className="pm-theme-badge">
            {status.active ? `Active (${sound.masterVolume}%)` : status.reason}
          </span>
        </div>

        <div className="pm-color-picker-row">
          <button
            type="button"
            className="pm-secondary-button pm-button-small"
            onClick={toggleMuteSounds}
          >
            {sound.muted ? "Unmute Audio" : "Quick Mute"}
          </button>
          <button
            type="button"
            className="pm-button pm-button-quiet pm-button-small"
            onClick={resetSoundSettings}
          >
            Reset Sound Defaults
          </button>
        </div>
      </div>

      {/* Sound Profile Packs */}
      <div>
        <span className="pm-field-label">Acoustic Profile Pack</span>
        <div className="pm-sound-pack-grid" role="group" aria-label="Sound profile packs">
          {SOUND_PACK_PRESETS.map((pack) => {
            const selected = sound.pack === pack.id;
            return (
              <button
                key={pack.id}
                type="button"
                className={`pm-sound-pack-card ${selected ? "is-selected" : ""}`}
                aria-pressed={selected}
                onClick={() => applySoundPack(pack.id)}
              >
                <strong>{pack.name}</strong>
                <small>{pack.description}</small>
              </button>
            );
          })}
        </div>
      </div>

      {/* Volume, Cooldown & Focus Gates */}
      <div className="pm-sound-controls-row">
        <div className="pm-color-role-card">
          <label className="pm-field-label pm-tabular" htmlFor="pm-sound-master-volume">
            Master Volume ({sound.masterVolume}%)
          </label>
          <input
            id="pm-sound-master-volume"
            type="range"
            min={0}
            max={100}
            value={sound.masterVolume}
            className="pm-sound-slider"
            onChange={(e) =>
              updateSoundSettings({
                masterVolume: Number.parseInt(e.target.value, 10) || 0,
              })
            }
          />

          <label className="pm-field-label" htmlFor="pm-sound-cooldown">
            Event Cooldown Guard
          </label>
          <select
            id="pm-sound-cooldown"
            className="pm-sound-select"
            value={sound.cooldownMs}
            onChange={(e) =>
              updateSoundSettings({
                cooldownMs: Number.parseInt(e.target.value, 10) as 0 | 150 | 300 | 600,
              })
            }
          >
            <option value={0}>0 ms (Immediate)</option>
            <option value={150}>150 ms (Balanced)</option>
            <option value={300}>300 ms (Calm)</option>
            <option value={600}>600 ms (Minimal)</option>
          </select>
        </div>

        <div className="pm-color-role-card">
          <div className="pm-switch-row">
            <div>
              <strong>Only When Focused</strong>
              <small>Silence alerts in background tabs</small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={sound.onlyWhenFocused}
              aria-label="Only play sounds when window is focused"
              className={`pm-switch ${sound.onlyWhenFocused ? "is-on" : ""}`}
              onClick={() =>
                updateSoundSettings({ onlyWhenFocused: !sound.onlyWhenFocused })
              }
            >
              <span />
            </button>
          </div>

          <div className="pm-switch-row">
            <div>
              <strong>Quiet Hours Schedule</strong>
              <small>Pause sounds during focus hours</small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={sound.quietHoursEnabled}
              aria-label="Toggle quiet hours schedule"
              className={`pm-switch ${sound.quietHoursEnabled ? "is-on" : ""}`}
              onClick={() =>
                updateSoundSettings({ quietHoursEnabled: !sound.quietHoursEnabled })
              }
            >
              <span />
            </button>
          </div>

          {sound.quietHoursEnabled && (
            <div className="pm-sound-quiet-grid">
              <div>
                <label className="pm-field-label" htmlFor="pm-quiet-start">
                  Quiet Start
                </label>
                <input
                  id="pm-quiet-start"
                  type="time"
                  className="pm-sound-select"
                  value={sound.quietHoursStart}
                  onChange={(e) =>
                    updateSoundSettings({ quietHoursStart: e.target.value })
                  }
                />
              </div>
              <div>
                <label className="pm-field-label" htmlFor="pm-quiet-end">
                  Quiet End
                </label>
                <input
                  id="pm-quiet-end"
                  type="time"
                  className="pm-sound-select"
                  value={sound.quietHoursEnd}
                  onChange={(e) =>
                    updateSoundSettings({ quietHoursEnd: e.target.value })
                  }
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Per-Event Acoustic Mapping */}
      <div className="pm-sound-event-list" role="list" aria-label="Sound event mappings">
        {SOUND_EVENT_CATALOG.map((meta) => {
          const eventCfg = sound.events[meta.id];
          return (
            <div key={meta.id} className="pm-sound-event-row" role="listitem">
              <div>
                <strong style={{ fontSize: 13 }}>{meta.label}</strong>
                <small style={{ display: "block", fontSize: 11.5, color: "var(--pm-text-muted)" }}>
                  {meta.triggerHint}
                </small>
              </div>

              <select
                aria-label={`Tone patch for ${meta.label}`}
                className="pm-sound-select"
                value={eventCfg.patch}
                onChange={(e) =>
                  updateSoundEvent(meta.id, { patch: e.target.value as SoundPatchId })
                }
              >
                {SOUND_PATCH_CATALOG.map((patch) => (
                  <option key={patch.id} value={patch.id}>
                    {patch.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className="pm-secondary-button pm-button-small"
                onClick={() => previewSoundPatch(eventCfg.patch, sound.masterVolume)}
              >
                Preview
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={eventCfg.enabled}
                aria-label={`Enable sound for ${meta.label}`}
                className={`pm-switch ${eventCfg.enabled ? "is-on" : ""}`}
                onClick={() =>
                  updateSoundEvent(meta.id, { enabled: !eventCfg.enabled })
                }
              >
                <span />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
