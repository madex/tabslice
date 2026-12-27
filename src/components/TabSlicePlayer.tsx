import * as alphaTab from '@coderline/alphatab';
import {
  AudioLines,
  Check,
  ChevronDown,
  CloudUpload,
  Code2,
  Copy,
  Download,
  FileAudio,
  FolderOpen,
  Guitar,
  Link2,
  Maximize2,
  Minimize2,
  Minus,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Printer,
  Repeat,
  RotateCcw,
  Rows3,
  SlidersHorizontal,
  TrendingUp,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {DEMO_SCORES} from '../data/demoScores';
import {AudioSyncPoint, extractAudioSyncPoints, synthTimeToAudioTime} from '../lib/audioSync';
import type {BufferedBackingAudio} from '../lib/bufferedBackingAudio';
import {disableIosPlaybackAudio, isIosLike, preparePlaybackAudio} from '../lib/iosAudio';
import {MidiReloadCoordinator} from '../lib/midiReload';
import {observeNotationDots} from '../lib/notationDots';
import {readPlayerPreferences, rememberPlayerPreferences, type ScrollMode} from '../lib/playerPreferences';
import {initialTrackIndexes} from '../lib/trackSelection';
import {
  CountInModeParam,
  DEFAULT_EMBED_HEIGHT,
  SliceRecord,
  SoundFontPresetId,
  StaveModeParam,
  buildSliceIframeCode,
  buildSliceShareUrl,
  formatNameFallback,
} from '../types/slice';
import {ActiveFretNote, FretboardVisualizer} from './FretboardVisualizer';
import {MetronomeIcon} from './MetronomeIcon';

export type SoundFontId = SoundFontPresetId | 'custom';
export type CountInMode = CountInModeParam;

export interface TabSlicePlayerProps {
  /** True when rendered via /slices/:id/embed/ or ?embed=1 inside an iframe */
  isEmbedMode: boolean;
  /** Optional server-hosted slice to load from /api/slices/:id/file */
  activeSlice?: SliceRecord | null;
  /** Optional remote Guitar Pro / MusicXML / alphaTex file URL (?file=...) */
  initialFileUrl?: string | null;
  /** Built-in fallback demo id */
  demoId: string;
  /** Callback when user wants to publish a locally dropped file to the server */
  onPublishLocalFile?: (file: File) => void;
  /** Initial iframe / player options */
  initialShowHeader?: boolean;
  initialLayout?: 'page' | 'horizontal';
  defaultLayout?: 'page' | 'horizontal';
  initialStaveProfile?: StaveModeParam;
  initialTracks?: number[];
  initialFretboard?: boolean;
  initialMetronome?: boolean;
  initialCountIn?: CountInMode;
  initialLoop?: boolean;
  initialSpeed?: number;
  initialSoundFont?: SoundFontPresetId;
  initialDark?: boolean;
  /** Show the player at the size of the course embed. */
  embedPreviewMode?: boolean;
  onToggleEmbedPreview?: () => void;
}

interface TrackMixerState {
  volume: number; // 0..2 (alphaTab volume ratio, 1 = 100%)
  muted: boolean;
  solo: boolean;
  transpose: number; // -12..+12 semitones
  program: number; // General MIDI program 0..127
}

interface TempoTrainerConfig {
  enabled: boolean;
  startBpm: number;
  targetBpm: number;
  stepBpm: number;
  repeatEvery: number;
  completedLoops: number;
}

interface AudioTrackState {
  url: string | null;
  name: string;
  source: 'embedded' | 'custom' | null;
  volume: number; // 0..1
  muted: boolean;
  solo: boolean;
  offsetMs: number;
}

type PopoverType = 'mixer' | 'sound' | 'speed' | 'view' | 'menu' | null;
type TrackDisplayMode = 'active' | 'multi';

const ACCEPTED_EXTENSIONS = '.gp,.gp3,.gp4,.gp5,.gpx,.gp7,.gp8,.xml,.musicxml,.mxl,.cap,.tex';
const SPEED_PRESETS = [0.5, 0.7, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
const SOUNDFONT_STORAGE_KEY = 'tabslice:soundfont:v2';
const DEFAULT_ZOOM = 0.9;
const SCROLL_MODES: Record<ScrollMode, alphaTab.ScrollMode> = {
  continuous: alphaTab.ScrollMode.Continuous,
  offscreen: alphaTab.ScrollMode.OffScreen,
  off: alphaTab.ScrollMode.Off,
};

const SOUNDFONT_OPTIONS: Array<{
  id: SoundFontPresetId;
  name: string;
  hint: string;
}> = [
  {
    id: 'generaluser',
    name: 'GeneralUser GS 2.0.3',
    hint: '30,8 MB',
  },
  {
    id: 'fluidr3',
    name: 'FluidR3 GM (Studio)',
    hint: '22 MB',
  },
  {
    id: 'musescore',
    name: 'MuseScore General HD',
    hint: '38 MB',
  },
  {
    id: 'sonivox',
    name: 'Sonivox Kompakt',
    hint: 'Schnell · 1,3 MB',
  },
];

const INSTRUMENT_PRESETS: Array<{program: number; label: string}> = [
  {program: 33, label: 'E-Bass (Fingerstyle)'},
  {program: 34, label: 'E-Bass (Plektrum / Pick)'},
  {program: 35, label: 'Fretless Bass'},
  {program: 36, label: 'Slap Bass'},
  {program: 32, label: 'Akustik- / Kontrabass'},
  {program: 25, label: 'Akustikgitarre (Stahl)'},
  {program: 24, label: 'Akustikgitarre (Nylon)'},
  {program: 26, label: 'E-Gitarre (Jazz)'},
  {program: 27, label: 'E-Gitarre (Clean)'},
  {program: 28, label: 'E-Gitarre (Muted)'},
  {program: 29, label: 'E-Gitarre (Overdrive)'},
  {program: 30, label: 'E-Gitarre (Distortion)'},
  {program: 0, label: 'Klavier (Acoustic Grand)'},
];

function getInitialSoundFont(paramSf: SoundFontPresetId | undefined, isEmbedMode: boolean): SoundFontPresetId {
  if (paramSf) return paramSf;
  if (isEmbedMode) return 'sonivox';
  try {
    const saved = window.localStorage.getItem(SOUNDFONT_STORAGE_KEY);
    if (
      saved === 'generaluser' ||
      saved === 'fluidr3' ||
      saved === 'musescore' ||
      saved === 'sonivox'
    ) {
      return saved;
    }
  } catch {
    // Ignore restricted iframe storage
  }
  // iPhones/iPads have less memory and slower networks; the compact 1.3 MB
  // Sonivox bank starts playing almost instantly there.
  return isIosLike() ? 'sonivox' : 'generaluser';
}

function getSoundFontUrl(id: SoundFontPresetId): string {
  return `${import.meta.env.BASE_URL}api/soundfonts/${id}`;
}

function formatTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

function getTrackName(track: alphaTab.model.Track): string {
  return track.name.trim() || `Spur ${track.index + 1}`;
}

function renderWithStartTracks(
  api: alphaTab.AlphaTabApi,
  source: string | Uint8Array,
  startTracks: number[] = [],
): boolean {
  if (!startTracks.length && typeof source === 'string') {
    api.tex(source);
    return true;
  }

  try {
    let score: alphaTab.model.Score;
    if (typeof source === 'string') {
      const parser = new alphaTab.importer.AlphaTexImporter();
      parser.initFromString(source, api.settings);
      score = parser.readScore();
    } else {
      score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(source, api.settings);
    }

    const file = typeof source === 'string' ? undefined : source;
    api.renderScore(score, initialTrackIndexes(score.tracks, startTracks, file));
    return true;
  } catch {
    return false;
  }
}

function applySheetColors(settings: alphaTab.Settings, darkSheet: boolean) {
  const Color = alphaTab.model.Color;
  const res = settings.display.resources;
  if (darkSheet) {
    res.mainGlyphColor = Color.fromJson('#FFFFFF')!;
    res.secondaryGlyphColor = Color.fromJson('#C2C2C2')!;
    res.scoreInfoColor = Color.fromJson('#FFFFFF')!;
    res.staffLineColor = Color.fromJson('#D1D1D1')!;
    res.barSeparatorColor = Color.fromJson('#F2F2F2')!;
    res.barNumberColor = Color.fromJson('#DADADA')!;
  } else {
    res.mainGlyphColor = Color.fromJson('#000000')!;
    res.secondaryGlyphColor = Color.fromJson('#333333')!;
    res.scoreInfoColor = Color.fromJson('#171717')!;
    res.staffLineColor = Color.fromJson('#282828')!;
    res.barSeparatorColor = Color.fromJson('#000000')!;
    res.barNumberColor = Color.fromJson('#333333')!;
  }
}

/**
 * The rendered sheet never shows song metadata. The title belongs to the
 * player's top bar and is only rendered there while the header is enabled.
 */
function hideScoreMetadata(settings: alphaTab.Settings) {
  const hidden = [
    alphaTab.NotationElement.ScoreTitle,
    alphaTab.NotationElement.ScoreSubTitle,
    alphaTab.NotationElement.ScoreArtist,
    alphaTab.NotationElement.ScoreAlbum,
    alphaTab.NotationElement.ScoreWords,
    alphaTab.NotationElement.ScoreMusic,
    alphaTab.NotationElement.ScoreWordsAndMusic,
    alphaTab.NotationElement.ScoreCopyright,
  ];
  hidden.forEach((element) => settings.notation.elements.set(element, false));
}

interface DockMenuRowProps {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  active?: boolean;
  trailing?: React.ReactNode;
  onClick: () => void;
}

const DockMenuRow: React.FC<DockMenuRowProps> = ({
  icon,
  label,
  hint,
  active,
  trailing,
  onClick,
}) => (
  <button
    type="button"
    aria-pressed={active}
    onClick={onClick}
    className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-zinc-200 hover:bg-white/8 transition-colors"
  >
    <span
      className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
        active ? 'bg-blue-600/30 text-blue-300' : 'bg-white/8 text-zinc-400'
      }`}
    >
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-[13px] leading-tight truncate">{label}</span>
      {hint && (
        <span className="block text-[10px] leading-tight text-zinc-500 truncate">{hint}</span>
      )}
    </span>
    {trailing}
    {active && !trailing && <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />}
  </button>
);

function mapStaveProfile(profile: StaveModeParam): alphaTab.StaveProfile {
  switch (profile) {
    case 'scoretab':
      return alphaTab.StaveProfile.ScoreTab;
    case 'tab':
      return alphaTab.StaveProfile.Tab;
    case 'score':
      return alphaTab.StaveProfile.Score;
    default:
      return alphaTab.StaveProfile.Default;
  }
}

/**
 * Tab-only staves lose all note-length information unless rhythm notation is
 * enabled explicitly. With the score visible alphaTab can decide on its own.
 */
function applyStaveProfile(settings: alphaTab.Settings, profile: StaveModeParam) {
  settings.display.staveProfile = mapStaveProfile(profile);
  settings.notation.rhythmMode =
    profile === 'tab'
      ? alphaTab.TabRhythmMode.ShowWithBars
      : alphaTab.TabRhythmMode.Automatic;
}

export const TabSlicePlayer: React.FC<TabSlicePlayerProps> = ({
  isEmbedMode,
  activeSlice = null,
  initialFileUrl,
  demoId,
  onPublishLocalFile,
  initialShowHeader = true,
  initialLayout,
  defaultLayout = 'page',
  initialStaveProfile,
  initialTracks = [],
  initialFretboard = false,
  initialMetronome = false,
  initialCountIn = 'first',
  initialLoop = false,
  initialSpeed = 1,
  initialSoundFont,
  initialDark,
  embedPreviewMode = false,
  onToggleEmbedPreview,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const dockPanelRef = useRef<HTMLElement>(null);
  const mixerButtonRef = useRef<HTMLButtonElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const soundFontInputRef = useRef<HTMLInputElement>(null);
  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const bufferedAudioRef = useRef<{
    url: string;
    load: Promise<BufferedBackingAudio | null>;
    ready: BufferedBackingAudio | null;
  } | null>(null);
  const activeBufferedAudioRef = useRef<BufferedBackingAudio | null>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);
  const midiReloadRef = useRef<MidiReloadCoordinator | null>(null);
  const primaryTrackIndexRef = useRef(0);
  const repeatRestartTimerRef = useRef<number | null>(null);

  // Score & track state
  const [score, setScore] = useState<alphaTab.model.Score | null>(null);
  const [selectedTrackIndexes, setSelectedTrackIndexes] = useState<number[]>([0]);
  const [trackDisplayMode, setTrackDisplayMode] = useState<TrackDisplayMode>('multi');
  const [activeTrackIndex, setActiveTrackIndex] = useState<number>(0);
  const [mixerState, setMixerState] = useState<Record<number, TrackMixerState>>({});
  const appliedMix = useRef(new Map<alphaTab.model.Track, {muted: boolean; solo: boolean}>());
  const [sourceLabel, setSourceLabel] = useState<string>('Partitur');
  const [isLoadingScore, setIsLoadingScore] = useState<boolean>(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Dedicated Audio-Spur / Backing Track state (embedded GP7/8 audio OR user MP3/WAV/OGG)
  const [audioTrack, setAudioTrack] = useState<AudioTrackState>({
    url: null,
    name: '',
    source: null,
    volume: 0.85,
    muted: false,
    solo: false,
    offsetMs: 0,
  });
  const [embeddedSyncPointCount, setEmbeddedSyncPointCount] = useState<number>(0);
  const audioSyncPointsRef = useRef<AudioSyncPoint[]>([]);
  const backingAudioUrlRef = useRef<string | null>(null);
  const preparedAudioRef = useRef<{element: HTMLAudioElement; source: string} | null>(null);
  const failedAudioUrlRef = useRef<string | null>(null);
  const [backingAudioError, setBackingAudioError] = useState<string | null>(null);
  const pendingPlaybackRef = useRef<AbortController | null>(null);
  const [isPreparingPlayback, setIsPreparingPlayback] = useState(false);
  const [isIos] = useState(isIosLike);

  // SoundFont & playback state
  const [preferences] = useState(readPlayerPreferences);
  const [initialSoundFontId] = useState(() =>
    getInitialSoundFont(initialSoundFont ?? preferences.soundFont, isEmbedMode),
  );
  const [activeSoundFont, setActiveSoundFont] = useState<SoundFontId>(initialSoundFontId);
  const [customSoundFontName, setCustomSoundFontName] = useState<string | null>(null);
  const [soundFontProgress, setSoundFontProgress] = useState<number>(0);
  const [isSwitchingSoundFont, setIsSwitchingSoundFont] = useState<boolean>(false);
  const [isPlayerReady, setIsPlayerReady] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTimeMs, setCurrentTimeMs] = useState<number>(0);
  const [endTimeMs, setEndTimeMs] = useState<number>(0);
  const [endTick, setEndTick] = useState<number>(0);
  const [playbackRange, setPlaybackRange] = useState<{startTick: number; endTick: number} | null>(
    null,
  );

  // Practice controls: Speed, BPM, Tempo-Trainer, Metronome, Count-in
  const [speed, setSpeed] = useState<number>(
    Math.min(2, Math.max(0.25, Number.isFinite(initialSpeed) ? initialSpeed : 1)),
  );
  const [bpmInputText, setBpmInputText] = useState<string>('112');
  const [tempoTab, setTempoTab] = useState<'tempo' | 'trainer'>('tempo');
  const [trainer, setTrainer] = useState<TempoTrainerConfig>({
    enabled: false,
    startBpm: 80,
    targetBpm: 112,
    stepBpm: 5,
    repeatEvery: 1,
    completedLoops: 0,
  });

  const [isLooping, setIsLooping] = useState<boolean>(initialLoop);
  const [metronomeOn, setMetronomeOn] = useState<boolean>(initialMetronome);
  const [metronomeVolume, setMetronomeVolume] = useState<number>(0.85);
  const [metronomeTickRight, setMetronomeTickRight] = useState<boolean>(true);
  const [countInMode, setCountInMode] = useState<CountInMode>(initialCountIn);
  const [masterVolume, setMasterVolume] = useState<number>(1);
  const [isMasterMuted, setIsMasterMuted] = useState<boolean>(false);

  // Display / View settings
  const [showHeader, setShowHeader] = useState<boolean>(initialShowHeader);
  const [layoutMode, setLayoutMode] = useState(initialLayout ?? preferences.layout ?? defaultLayout);
  const [staveProfile, setStaveProfile] = useState<StaveModeParam>(initialStaveProfile ?? preferences.stave ?? 'default');
  const [zoom, setZoom] = useState(preferences.zoom ?? DEFAULT_ZOOM);
  const [scrollMode, setScrollMode] = useState<ScrollMode>(preferences.scrollMode ?? 'continuous');
  const [darkPreference, setDarkPreference] = useState(initialDark ?? preferences.dark);
  const [prefersDark, setPrefersDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const darkSheet = darkPreference ?? prefersDark;
  const [showFretboard, setShowFretboard] = useState<boolean>(initialFretboard);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [activePopover, setActivePopover] = useState<PopoverType>(null);

  useEffect(() => {
    if (activePopover) dockPanelRef.current?.focus();
  }, [activePopover]);

  // Share menu / embed dialog
  const [shareDialogOpen, setShareDialogOpen] = useState<boolean>(false);
  const [copiedHint, setCopiedHint] = useState<string | null>(null);
  const copiedHintTimerRef = useRef<number | null>(null);

  // Downloadable source file of the loaded score (server slice, ?file= or local drop)
  const [remoteFileName, setRemoteFileName] = useState<string | null>(null);
  const [remoteFileUrl, setRemoteFileUrl] = useState<string | null>(null);

  // Drag & drop Guitar Pro local draft
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [localDraftFile, setLocalDraftFile] = useState<File | null>(null);

  // Active fretboard notes synced from alphaTab activeBeatsChanged
  const [activeFretNotes, setActiveFretNotes] = useState<ActiveFretNote[]>([]);

  // Live refs for event callbacks
  const scoreRef = useRef<alphaTab.model.Score | null>(null);
  const speedRef = useRef<number>(speed);
  const isLoopingRef = useRef<boolean>(isLooping);
  const countInModeRef = useRef<CountInMode>(countInMode);
  const metronomeOnRef = useRef<boolean>(metronomeOn);
  const metronomeVolRef = useRef<number>(metronomeVolume);
  const trainerRef = useRef<TempoTrainerConfig>(trainer);
  const playbackRangeRef = useRef<{startTick: number; endTick: number} | null>(playbackRange);
  const audioTrackRef = useRef<AudioTrackState>(audioTrack);
  const masterVolumeRef = useRef<number>(masterVolume);
  const isMasterMutedRef = useRef<boolean>(isMasterMuted);
  const manualStopRef = useRef<boolean>(false);

  useEffect(() => {
    primaryTrackIndexRef.current = activeTrackIndex;
  }, [activeTrackIndex]);
  useEffect(() => {
    scoreRef.current = score;
  }, [score]);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);
  useEffect(() => {
    isLoopingRef.current = isLooping;
  }, [isLooping]);
  useEffect(() => {
    countInModeRef.current = countInMode;
  }, [countInMode]);
  useEffect(() => {
    metronomeOnRef.current = metronomeOn;
  }, [metronomeOn]);
  useEffect(() => {
    metronomeVolRef.current = metronomeVolume;
  }, [metronomeVolume]);
  useEffect(() => {
    trainerRef.current = trainer;
  }, [trainer]);
  useEffect(() => {
    playbackRangeRef.current = playbackRange;
  }, [playbackRange]);
  useEffect(() => {
    audioTrackRef.current = audioTrack;
  }, [audioTrack]);
  useEffect(() => {
    masterVolumeRef.current = masterVolume;
  }, [masterVolume]);
  useEffect(() => {
    isMasterMutedRef.current = isMasterMuted;
  }, [isMasterMuted]);

  const baseTempo = score?.tempo || 120;
  const effectiveBpm = Math.max(15, Math.round(baseTempo * speed));

  useEffect(() => {
    setBpmInputText(String(effectiveBpm));
  }, [effectiveBpm]);

  const applyBackingAudioMix = useCallback(() => {
    const track = audioTrackRef.current;
    const muted = track.muted || isMasterMutedRef.current;
    const volume = Math.max(0, Math.min(1, track.volume * masterVolumeRef.current));
    activeBufferedAudioRef.current?.setVolume(muted ? 0 : volume);
    const audio = audioElRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted || Boolean(pendingPlaybackRef.current);
    }
  }, []);

  useEffect(applyBackingAudioMix, [audioTrack, masterVolume, isMasterMuted, applyBackingAudioMix]);

  // Visibility only changes notation. Backing-track solo temporarily overrides
  // MIDI mute settings without losing individual choices when it ends.
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !score || !isPlayerReady) return;
    for (const track of score.tracks) {
      const state = mixerState[track.index];
      if (!state) continue;
      const previous = appliedMix.current.get(track);
      const muted = audioTrack.solo || state.muted;
      if (previous?.muted !== muted) api.changeTrackMute([track], muted);
      if (previous?.solo !== state.solo) api.changeTrackSolo([track], state.solo);
      appliedMix.current.set(track, {muted, solo: state.solo});
    }
  }, [score, mixerState, audioTrack.solo, isPlayerReady]);

  useEffect(() => {
    const audio = audioElRef.current;
    if (!audio) return;
    audio.playbackRate = Math.min(2, Math.max(0.25, speed));
    const audioAny = audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if (typeof audioAny.preservesPitch === 'boolean') audioAny.preservesPitch = true;
    if (typeof audioAny.webkitPreservesPitch === 'boolean') audioAny.webkitPreservesPitch = true;
  }, [audioTrack.url, speed]);

  const cancelPlaybackPreparation = useCallback(() => {
    pendingPlaybackRef.current?.abort();
  }, []);

  useEffect(() => {
    const url = audioTrack.url;
    if (!isIos || !url || typeof AudioContext === 'undefined') return;
    const output = apiRef.current?.player?.output;
    const context = output && 'context' in output ? output.context : undefined;
    if (!(context instanceof AudioContext) || !context.audioWorklet) return;

    // Reuse the Guitar Pro bytes already loaded with the score. The worklet
    // shares the synth's clock and avoids Safari's post-seek media stalls.
    const embeddedBytes = audioTrack.source === 'embedded' ? score?.backingTrack?.rawAudioFile : undefined;
    const controller = new AbortController();
    const {signal} = controller;
    const backing = {
      url,
      ready: null as BufferedBackingAudio | null,
      load: import('../lib/bufferedBackingAudio')
        .then(({loadBufferedBackingAudio}) => loadBufferedBackingAudio(context, url, embeddedBytes, signal))
        .then((ready) => {
          if (signal.aborted) {
            ready?.dispose();
            return null;
          }
          backing.ready = ready;
          return ready;
        }, () => null),
    };
    bufferedAudioRef.current = backing;
    return () => {
      bufferedAudioRef.current = null;
      if (activeBufferedAudioRef.current === backing.ready) activeBufferedAudioRef.current = null;
      controller.abort();
      backing.ready?.dispose();
    };
  }, [audioTrack.url, audioTrack.source, isIos, score]);

  // Revoke previous Blob URLs when audioTrack changes or component unmounts
  useEffect(() => {
    const currentUrl = audioTrack.url;
    setBackingAudioError(null);
    return () => {
      pendingPlaybackRef.current?.abort();
      preparedAudioRef.current = null;
      if (currentUrl && currentUrl.startsWith('blob:')) {
        URL.revokeObjectURL(currentUrl);
      }
    };
  }, [audioTrack.url]);

  const prepareAudioFromGesture = useCallback(() => {
    failedAudioUrlRef.current = null;
    setBackingAudioError(null);
    // On iOS, startPlayback keeps the media playing (muted) until it has decoded.
    preparePlaybackAudio(isIos ? null : audioElRef.current);
  }, [isIos]);

  const syncAudioTrackToTime = useCallback(
    (timeMs: number, shouldPlay: boolean | undefined, songEndMs: number, isSeek = false) => {
      const audio = audioElRef.current;
      const track = audioTrackRef.current;
      if (!audio || !track.url) return;

      // Embedded Guitar Pro backing tracks carry sync points that map the score
      // timeline to the audio file. Custom audio tracks play 1:1.
      const buffered = activeBufferedAudioRef.current;
      const playbackSpeed = apiRef.current?.playbackSpeed ?? speedRef.current;
      const syncPoints = audioSyncPointsRef.current;
      const hasSyncPoints = track.source === 'embedded' && syncPoints.length > 0;
      const syncOptions = {
        speed: playbackSpeed,
        songEndTime: songEndMs * playbackSpeed,
        audioDuration: (buffered?.duration ?? (Number.isFinite(audio.duration) ? audio.duration : 0)) * 1000,
      };
      const audioTimeMs = hasSyncPoints ? synthTimeToAudioTime(timeMs, syncPoints, syncOptions) : timeMs;
      if (buffered) {
        if (shouldPlay) {
          const position = hasSyncPoints ? audioTimeMs : timeMs * playbackSpeed;
          // Use the slope of the current GP sync segment, including the selected tempo.
          const rate = hasSyncPoints
            ? synthTimeToAudioTime(timeMs + 1, syncPoints, syncOptions) - audioTimeMs
            : playbackSpeed;
          buffered.sync(position / 1000, Math.max(0, rate), track.offsetMs / 1000, isSeek);
        } else if (shouldPlay === false) {
          buffered.pause();
        }
        return;
      }

      const targetSec = Math.max(0, (audioTimeMs + track.offsetMs) / 1000);
      const drift = Math.abs(audio.currentTime - targetSec);
      const prepared = preparedAudioRef.current;
      // On iOS a seek before the decoder has played can get stuck even when the file is buffered.
      const canSeek = !isIos || (prepared?.element === audio && prepared.source === audio.src &&
        audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
      const canCorrectDrift = !audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
      if (canSeek && (isSeek ? drift > 0.02 : canCorrectDrift && drift > 0.14)) {
        try {
          audio.currentTime = targetSec;
        } catch {
          // Ignore seek before metadata loaded
        }
      }
      if (shouldPlay && audio.paused && track.url !== failedAudioUrlRef.current) {
        const source = audio.src;
        void audio.play().then(() => {
          if (audioElRef.current === audio && audio.src === source) {
            preparedAudioRef.current = {element: audio, source};
            setBackingAudioError(null);
          }
        }, (error: DOMException) => {
          if (error.name === 'AbortError' || audioElRef.current !== audio || audio.src !== source) {
            return;
          }
          preparedAudioRef.current = null;
          failedAudioUrlRef.current = track.url;
          setBackingAudioError(error.name === 'NotAllowedError'
            ? 'Der Browser hat die Begleitspur blockiert. Bitte pausiere und tippe erneut auf Abspielen.'
            : 'Die Begleitspur konnte nicht abgespielt werden.');
        });
      } else if (shouldPlay === false && !audio.paused && !pendingPlaybackRef.current) {
        audio.pause();
      }
    },
    [isIos],
  );

  const positionBackingAudio = useCallback(() => {
    const position = apiRef.current?.player?.currentPosition;
    if (position) {
      syncAudioTrackToTime(position.currentTime, undefined, position.endTime, true);
    }
  }, [syncAudioTrackToTime]);

  const startPlayback = useCallback((api: alphaTab.AlphaTabApi) => {
    const play = () => {
      if (midiReloadRef.current?.isReloading) {
        midiReloadRef.current.resumeOnLoad();
      } else {
        api.play();
      }
    };

    cancelPlaybackPreparation();
    const audio = audioElRef.current;
    if (!audio || !isIos || api.playerState === 1) {
      play();
      return;
    }

    const playBuffered = (buffered: BufferedBackingAudio) => {
      activeBufferedAudioRef.current = buffered;
      audio.pause();
      applyBackingAudioMix();
      setBackingAudioError(null);
      play();
    };
    const backing = bufferedAudioRef.current;
    if (backing?.ready) {
      playBuffered(backing.ready);
      return;
    }

    const source = audio.src;
    const prepared = preparedAudioRef.current;
    // Keep Safari's buffer and decoder in place across pause/resume.
    if (prepared?.element === audio && prepared.source === source &&
        !audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
      play();
      return;
    }

    // Keep Web Audio available when starting the synth after the media events.
    api.player?.output.activate();
    const pending = new AbortController();
    const {signal} = pending;
    pendingPlaybackRef.current = pending;
    setIsPreparingPlayback(true);
    let started = false;
    let loadingBuffer = Boolean(backing);
    let mediaError: string | undefined;
    const playbackErrorMessage = 'Die Begleitspur konnte nicht abgespielt werden.';

    const onReady = () => {
      if (audioElRef.current !== audio || audio.src !== source || apiRef.current !== api) {
        pending.abort();
      } else if (!loadingBuffer && (mediaError || (started && !audio.seeking))) {
        pending.abort();
        if (mediaError) setBackingAudioError(mediaError);
        play();
      }
    };
    const onError = (message: string) => {
      preparedAudioRef.current = null;
      failedAudioUrlRef.current = audioTrackRef.current.url;
      mediaError = message;
      onReady();
    };
    const timeout = window.setTimeout(() => {
      loadingBuffer = false;
      if (!started || audio.seeking) mediaError ??= 'Die Begleitspur lädt noch. Die Noten laufen bereits.';
      onReady();
    }, 2000);
    signal.addEventListener('abort', () => {
      window.clearTimeout(timeout);
      audio.pause();
      if (pendingPlaybackRef.current === pending) {
        pendingPlaybackRef.current = null;
        setIsPreparingPlayback(false);
      }
      applyBackingAudioMix();
    }, {once: true});
    audio.addEventListener('seeked', onReady, {signal});
    audio.addEventListener('canplay', onReady, {signal});
    audio.addEventListener('error', () => onError(playbackErrorMessage), {signal});
    applyBackingAudioMix();
    void backing?.load.then((ready) => {
      if (signal.aborted) return;
      loadingBuffer = false;
      if (ready && audioElRef.current === audio && audio.src === source && apiRef.current === api) {
        pending.abort();
        playBuffered(ready);
      } else {
        onReady();
      }
    });
    // Let WebKit start the decoder before seeking to the score offset.
    void audio.play().then(() => {
      if (signal.aborted || audioElRef.current !== audio || audio.src !== source) return;
      preparedAudioRef.current = {element: audio, source};
      positionBackingAudio();
      started = true;
      onReady();
    }, (error: DOMException) => {
      if (signal.aborted) return;
      onError(error.name === 'NotAllowedError'
        ? 'Der Browser hat die Begleitspur blockiert. Pausiere und tippe erneut auf Abspielen.'
        : playbackErrorMessage);
    });
  }, [applyBackingAudioMix, cancelPlaybackPreparation, isIos, positionBackingAudio]);

  const syncSynthLoopAndCountIn = useCallback((loopEnabled: boolean, mode: CountInMode) => {
    const api = apiRef.current;
    if (!api) return;
    api.countInVolume = mode === 'off' ? 0 : 1;
    api.isLooping = loopEnabled && mode !== 'always';
  }, []);

  useEffect(() => {
    syncSynthLoopAndCountIn(isLooping, countInMode);
  }, [isLooping, countInMode, syncSynthLoopAndCountIn]);

  const clearPendingRepeatRestart = useCallback(() => {
    if (repeatRestartTimerRef.current !== null) {
      window.clearTimeout(repeatRestartTimerRef.current);
      repeatRestartTimerRef.current = null;
    }
  }, []);

  // Load binary or text Guitar Pro / MusicXML / alphaTex file
  const loadLocalFile = useCallback(
    (file: File) => {
      const api = apiRef.current;
      if (!api) return;
      cancelPlaybackPreparation();
      backingAudioUrlRef.current = null;
      clearPendingRepeatRestart();
      midiReloadRef.current?.cancel();
      audioElRef.current?.pause();
      setErrorBanner(null);
      setIsLoadingScore(true);
      setLocalDraftFile(file);
      setRemoteFileUrl(null);
      setRemoteFileName(null);

      const ext = file.name.split('.').pop()?.toLowerCase();
      if (ext === 'tex') {
        const reader = new FileReader();
        reader.onload = () => {
          const text = typeof reader.result === 'string' ? reader.result : '';
          setSourceLabel(file.name);
          api.tex(text);
        };
        reader.onerror = () => {
          setIsLoadingScore(false);
          setErrorBanner(`Datei „${file.name}“ konnte nicht gelesen werden.`);
        };
        reader.readAsText(file);
        return;
      }

      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          setSourceLabel(file.name);
          const ok = renderWithStartTracks(api, new Uint8Array(reader.result));
          if (!ok) {
            setIsLoadingScore(false);
            setErrorBanner(
              `Format von „${file.name}“ wurde nicht erkannt. Unterstützt: .gp, .gp3–.gp8, .gpx, .xml, .musicxml, .tex`,
            );
          }
        }
      };
      reader.onerror = () => {
        setIsLoadingScore(false);
        setErrorBanner(`Datei „${file.name}“ konnte nicht gelesen werden.`);
      };
      reader.readAsArrayBuffer(file);
    },
    [cancelPlaybackPreparation, clearPendingRepeatRestart],
  );

  // Load remote file URL (/api/slices/:id/file or ?file=...)
  const loadRemoteUrl = useCallback(
    async (url: string, fileNameHint?: string, extHint?: string, startTracks: number[] = []) => {
      const api = apiRef.current;
      if (!api) return;
      cancelPlaybackPreparation();
      clearPendingRepeatRestart();
      midiReloadRef.current?.cancel();
      audioElRef.current?.pause();
      setErrorBanner(null);
      setIsLoadingScore(true);
      setLocalDraftFile(null);
      setRemoteFileUrl(null);
      setRemoteFileName(null);
      try {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const buffer = await response.arrayBuffer();
        const headerExt = response.headers.get('X-Slice-Ext')?.toLowerCase();
        const scoreUrl = new URL(response.url || url, window.location.href);
        const rawName = decodeURIComponent(scoreUrl.pathname.split('/').pop() || '');
        const fileName =
          fileNameHint ||
          (rawName && rawName !== 'file' ? rawName : 'Partitur.gp');
        setRemoteFileUrl(url);
        setRemoteFileName(fileName);
        const isTex =
          extHint === 'tex' || headerExt === 'tex' || fileName.toLowerCase().endsWith('.tex');

        setSourceLabel(fileName);
        const source = isTex ? new TextDecoder().decode(buffer) : new Uint8Array(buffer);
        backingAudioUrlRef.current =
          scoreUrl.origin === window.location.origin && /^\/api\/slices\/[^/]+\/file$/.test(scoreUrl.pathname)
            ? scoreUrl.pathname.replace(/\/file$/, '/backing-audio')
            : null;
        if (!renderWithStartTracks(api, source, startTracks)) {
          throw new Error('Nicht unterstütztes Dateiformat');
        }
      } catch (err) {
        setIsLoadingScore(false);
        const msg = err instanceof Error ? err.message : 'Unbekannter Fehler';
        setErrorBanner(
          `Datei konnte nicht geladen werden (${msg}). Prüfe URL/Server oder lade eine Guitar-Pro-Datei hoch.`,
        );
      }
    },
    [cancelPlaybackPreparation, clearPendingRepeatRestart],
  );

  // Initialize alphaTab API once on mount
  useEffect(() => {
    const mountEl = mountRef.current;
    const scrollEl = viewportRef.current;
    if (!mountEl || !scrollEl) return;

    const settings = new alphaTab.Settings();
    settings.core.fontDirectory = `${import.meta.env.BASE_URL}font/`;
    settings.core.engine = 'svg';
    settings.core.useWorkers = true;
    settings.display.layoutMode =
      layoutMode === 'horizontal'
        ? alphaTab.LayoutMode.Horizontal
        : alphaTab.LayoutMode.Page;
    applyStaveProfile(settings, staveProfile);
    settings.display.scale = zoom;
    const engraving = settings.display.resources.engravingSettings;
    engraving.staffLineThickness = 1.5;
    engraving.thinBarlineThickness = 1.75;
    engraving.legerLineThickness = 1.7;
    engraving.stemThickness = 1.25;
    applySheetColors(settings, darkSheet);
    hideScoreMetadata(settings);

    // Use Synthesizer mode so MIDI tracks remain individually mixable alongside our synchronized Audio-Spur!
    settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
    settings.player.enableCursor = true;
    settings.player.enableUserInteraction = true;
    settings.player.soundFont = getSoundFontUrl(initialSoundFontId);
    settings.player.scrollElement = scrollEl;
    settings.player.scrollMode = SCROLL_MODES[scrollMode];
    settings.player.scrollOffsetX = -40;
    settings.player.scrollOffsetY = -28;

    const api = new alphaTab.AlphaTabApi(mountEl, settings);
    apiRef.current = api;
    const midiReload = new MidiReloadCoordinator(api);
    midiReloadRef.current = midiReload;

    api.soundFontLoad.on((e) => {
      if (e.total > 0) {
        setSoundFontProgress(Math.round((e.loaded / e.total) * 100));
      }
    });

    api.soundFontLoaded.on(() => {
      setSoundFontProgress(100);
      setIsSwitchingSoundFont(false);
    });

    api.player?.soundFontLoadFailed.on((err: Error) => {
      setIsSwitchingSoundFont(false);
      setErrorBanner(
        `SoundFont konnte nicht geladen werden${err?.message ? ` (${err.message})` : ''}.`,
      );
    });

    api.playerReady.on(() => {
      setIsPlayerReady(true);
      api.playbackSpeed = Math.min(2, Math.max(0.25, initialSpeed));
      api.countInVolume = countInModeRef.current === 'off' ? 0 : 1;
      api.metronomeVolume = metronomeOnRef.current ? metronomeVolRef.current : 0;
      api.isLooping = isLoopingRef.current && countInModeRef.current !== 'always';
    });

    api.scoreLoaded.on((loadedScore) => {
      api.player?.resetChannelStates();
      appliedMix.current.clear();
      setScore(loadedScore);
      setIsLoadingScore(false);
      setErrorBanner(null);
      setPlaybackRange(null);
      setActiveFretNotes([]);

      // Detect embedded Guitar Pro 7/8 audio backing track and expose it as its own Audio-Spur!
      // The sync points stored in the GP file map the score timeline to the audio file.
      const syncPoints = extractAudioSyncPoints(loadedScore, (s) =>
        alphaTab.midi.MidiFileGenerator.generateSyncPoints(s),
      );
      audioSyncPointsRef.current = syncPoints;
      setEmbeddedSyncPointCount(syncPoints.length);

      const rawAudio = loadedScore.backingTrack?.rawAudioFile;
      if (rawAudio && rawAudio.length > 0) {
        // Let iOS request byte ranges over HTTP instead of seeking in a Blob.
        let url = isIos ? backingAudioUrlRef.current : null;
        if (!url) {
          const copy = new Uint8Array(rawAudio);
          const isMp4 = String.fromCharCode(...copy.subarray(4, 8)) === 'ftyp';
          url = URL.createObjectURL(new Blob([copy], {type: isMp4 ? 'audio/mp4' : 'audio/mpeg'}));
        }
        setAudioTrack({
          url,
          name: 'Eingebettete Audio-Spur (Guitar Pro)',
          source: 'embedded',
          volume: 0.9,
          muted: false,
          solo: false,
          offsetMs: 0,
        });
      } else {
        setAudioTrack((prev) =>
          prev.source === 'embedded'
            ? {url: null, name: '', source: null, volume: 0.85, muted: false, solo: false, offsetMs: 0}
            : prev,
        );
      }

      // Initialize Tempo-Trainer defaults to song's natural BPM (70% -> 100%)
      const songBpm = loadedScore.tempo || 120;
      setTrainer((prev) => ({
        ...prev,
        startBpm: Math.max(30, Math.round(songBpm * 0.7)),
        targetBpm: songBpm,
        completedLoops: 0,
      }));

      const initialIndexes = api.tracks.map((track) => track.index);
      setSelectedTrackIndexes(initialIndexes);
      setActiveTrackIndex(initialIndexes[0] ?? 0);
      setTrackDisplayMode(
        initialIndexes.length === 1 && loadedScore.tracks.length > 1 ? 'active' : 'multi',
      );

      const freshMixer: Record<number, TrackMixerState> = {};
      loadedScore.tracks.forEach((t) => {
        freshMixer[t.index] = {
          volume: 1,
          muted: t.playbackInfo.isMute,
          solo: t.playbackInfo.isSolo,
          transpose: 0,
          program: t.playbackInfo.program,
        };
      });
      setMixerState(freshMixer);
    });

    const dotObserver = observeNotationDots(mountEl);

    api.renderFinished.on(() => {
      setIsLoadingScore(false);
    });

    api.playerStateChanged.on((e) => {
      const playing = e.state === 1;
      setIsPlaying(playing);
      if (playing) {
        manualStopRef.current = false;
      } else {
        activeBufferedAudioRef.current?.pause();
        audioElRef.current?.pause();
      }
    });

    api.playerPositionChanged.on((e) => {
      setCurrentTimeMs(e.currentTime);
      setEndTimeMs(e.endTime);
      setEndTick(e.endTick);

      // Keep synchronized Audio-Spur tightly locked to alphaTab playback timeline!
      const playing = apiRef.current?.playerState === 1;
      syncAudioTrackToTime(e.currentTime, playing, e.endTime, e.isSeek);
    });

    api.playbackRangeChanged.on((e) => {
      if (e.playbackRange) {
        const range = {
          startTick: e.playbackRange.startTick,
          endTick: e.playbackRange.endTick,
        };
        setPlaybackRange(range);
        setIsLooping(true);
        api.isLooping = countInModeRef.current !== 'always';
      } else {
        setPlaybackRange(null);
      }
    });

    // Handles Tempo-Trainer progressive speedup AND Count-in on every repeat
    api.playerFinished.on(() => {
      activeBufferedAudioRef.current?.pause();
      audioElRef.current?.pause();
      if (manualStopRef.current) return;

      const looping = isLoopingRef.current;
      const mode = countInModeRef.current;
      const currentTrainer = trainerRef.current;
      const songBpm = scoreRef.current?.tempo || 120;

      if (looping && currentTrainer.enabled) {
        const nextLoops = currentTrainer.completedLoops + 1;
        const currentBpm = Math.round(songBpm * speedRef.current);
        let nextBpm = currentBpm;

        if (nextLoops % Math.max(1, currentTrainer.repeatEvery) === 0) {
          if (currentTrainer.startBpm <= currentTrainer.targetBpm) {
            nextBpm = Math.min(currentTrainer.targetBpm, currentBpm + currentTrainer.stepBpm);
          } else {
            nextBpm = Math.max(currentTrainer.targetBpm, currentBpm - currentTrainer.stepBpm);
          }
        }

        const nextSpeed = Math.min(2.5, Math.max(0.2, nextBpm / songBpm));
        if (Math.abs(nextSpeed - speedRef.current) > 0.002) {
          api.playbackSpeed = nextSpeed;
          setSpeed(nextSpeed);
        }

        setTrainer((prev) => ({...prev, completedLoops: nextLoops}));
      }

      if (looping && mode === 'always') {
        clearPendingRepeatRestart();
        repeatRestartTimerRef.current = window.setTimeout(() => {
          repeatRestartTimerRef.current = null;
          if (manualStopRef.current || !apiRef.current) return;
          const range = playbackRangeRef.current;
          apiRef.current.countInVolume = 1;
          apiRef.current.tickPosition = range ? range.startTick : 0;
          startPlayback(apiRef.current);
        }, 70);
      }
    });

    api.activeBeatsChanged.on((args) => {
      setMetronomeTickRight((prev) => !prev);

      const preferredTrackIndex = primaryTrackIndexRef.current;
      const notes: ActiveFretNote[] = [];

      for (const beat of args.activeBeats) {
        const beatTrackIndex = beat.voice?.bar?.staff?.track?.index;
        if (beatTrackIndex !== preferredTrackIndex) continue;
        for (const note of beat.notes) {
          if (note.isStringed && note.fret >= 0) {
            notes.push({
              stringNumber: note.string,
              fret: note.fret,
              isDead: note.isDead,
              isGhost: note.isGhost,
            });
          }
        }
      }
      setActiveFretNotes(notes);
    });

    api.error.on((err) => {
      setIsLoadingScore(false);
      setIsSwitchingSoundFont(false);
      setErrorBanner(err?.message || 'Fehler beim Parsen oder Rendern der Partitur.');
    });

    // Load initial score
    if (activeSlice) {
      loadRemoteUrl(
        `/api/slices/${encodeURIComponent(activeSlice.id)}/file`,
        activeSlice.fileName,
        activeSlice.ext,
        initialTracks,
      );
    } else if (initialFileUrl) {
      loadRemoteUrl(initialFileUrl, undefined, undefined, initialTracks);
    } else {
      const initialDemo = DEMO_SCORES.find((d) => d.id === demoId) ?? DEMO_SCORES[0];
      setSourceLabel(initialDemo.label);
      setRemoteFileUrl(null);
      setRemoteFileName(null);
      setLocalDraftFile(null);
      if (!renderWithStartTracks(api, initialDemo.tex, initialTracks)) {
        setIsLoadingScore(false);
        setErrorBanner('Die Demo-Partitur konnte nicht geladen werden.');
      }
    }

    return () => {
      dotObserver.disconnect();
      clearPendingRepeatRestart();
      audioElRef.current?.pause();
      midiReloadRef.current?.dispose();
      midiReloadRef.current = null;
      api.destroy();
      apiRef.current = null;
      disableIosPlaybackAudio();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setPrefersDark(scheme.matches);
    scheme.addEventListener('change', update);
    update();
    return () => scheme.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    applySheetColors(api.settings, darkSheet);
    api.updateSettings();
    if (api.score) api.render();
  }, [darkSheet]);

  // Load new server slice whenever activeSlice changes
  const prevSliceIdRef = useRef<string | null>(activeSlice?.id ?? null);
  useEffect(() => {
    const nextId = activeSlice?.id ?? null;
    if (!nextId || prevSliceIdRef.current === nextId) return;
    const startTracks = prevSliceIdRef.current === null ? initialTracks : [];
    prevSliceIdRef.current = nextId;
    const api = apiRef.current;
    if (!api || !activeSlice) return;
    manualStopRef.current = true;
    clearPendingRepeatRestart();
    audioElRef.current?.pause();
    api.pause();
    loadRemoteUrl(
      `/api/slices/${encodeURIComponent(activeSlice.id)}/file`,
      activeSlice.fileName,
      activeSlice.ext,
      startTracks,
    );
  }, [activeSlice, initialTracks, loadRemoteUrl, clearPendingRepeatRestart]);

  // PostMessage API bridge for parent websites embedding the iframe
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      const api = apiRef.current;
      if (!api) return;

      if (msg.type === 'tabslice:loadFile' && msg.data) {
        const bytes =
          msg.data instanceof Uint8Array
            ? msg.data
            : msg.data instanceof ArrayBuffer
              ? new Uint8Array(msg.data)
              : null;
        if (bytes) {
          cancelPlaybackPreparation();
          backingAudioUrlRef.current = null;
          const name = typeof msg.fileName === 'string' ? msg.fileName.split(/[/\\]/).pop() : null;
          setErrorBanner(null);
          setIsLoadingScore(true);
          setLocalDraftFile(null);
          setRemoteFileUrl(null);
          setRemoteFileName(null);
          setSourceLabel(name || 'GuitarPro.gp');
          if (!renderWithStartTracks(api, bytes)) {
            setIsLoadingScore(false);
            setErrorBanner('Die übergebene Partitur konnte nicht geladen werden.');
          }
        }
      } else if (msg.type === 'tabslice:loadUrl' && typeof msg.url === 'string') {
        loadRemoteUrl(msg.url);
      } else if (msg.type === 'tabslice:playPause') {
        if (pendingPlaybackRef.current || api.playerState === 1) {
          cancelPlaybackPreparation();
          api.pause();
        } else {
          startPlayback(api);
        }
      } else if (msg.type === 'tabslice:setSpeed' && typeof msg.speed === 'number') {
        const clamped = Math.min(2.5, Math.max(0.2, msg.speed));
        api.playbackSpeed = clamped;
        setSpeed(clamped);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [cancelPlaybackPreparation, loadRemoteUrl, startPlayback]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleSpeedChange = useCallback((newSpeed: number) => {
    const clamped = Math.min(2.5, Math.max(0.2, newSpeed));
    setSpeed(clamped);
    if (apiRef.current) {
      apiRef.current.playbackSpeed = clamped;
    }
  }, []);

  const handleBpmChange = useCallback(
    (targetBpm: number) => {
      const clampedBpm = Math.min(320, Math.max(20, Math.round(targetBpm)));
      handleSpeedChange(clampedBpm / Math.max(1, baseTempo));
    },
    [baseTempo, handleSpeedChange],
  );

  const handlePlayPause = useCallback(() => {
    const api = apiRef.current;
    if (!api || !isPlayerReady) return;
    if (pendingPlaybackRef.current || api.playerState === 1) {
      manualStopRef.current = true;
      cancelPlaybackPreparation();
      clearPendingRepeatRestart();
      midiReloadRef.current?.cancelResume();
      audioElRef.current?.pause();
      api.pause();
    } else {
      manualStopRef.current = false;
      prepareAudioFromGesture();
      api.countInVolume = countInMode === 'off' ? 0 : 1;
      startPlayback(api);
    }
  }, [cancelPlaybackPreparation, clearPendingRepeatRestart, countInMode, isPlayerReady, prepareAudioFromGesture, startPlayback]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const api = apiRef.current;
      if (!api) return;

      if (e.code === 'Space' && !target?.closest('button, a')) {
        e.preventDefault();
        handlePlayPause();
      } else if (e.key === 'Escape') {
        if (shareDialogOpen) {
          setShareDialogOpen(false);
        } else if (activePopover) {
          setActivePopover(null);
          if (activePopover === 'menu') moreButtonRef.current?.focus();
        } else if (playbackRange) {
          api.playbackRange = null;
          setPlaybackRange(null);
        }
      } else if (e.key === 'l' || e.key === 'L') {
        setIsLooping((prev) => !prev);
      } else if (e.key === 'm' || e.key === 'M') {
        setMetronomeOn((prev) => {
          const next = !prev;
          api.metronomeVolume = next ? metronomeVolume : 0;
          return next;
        });
      } else if (e.key === 'c' || e.key === 'C') {
        setCountInMode((prev) =>
          prev === 'off' ? 'first' : prev === 'first' ? 'always' : 'off',
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleBpmChange(effectiveBpm + 5);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleBpmChange(effectiveBpm - 5);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handlePlayPause,
    metronomeVolume,
    activePopover,
    shareDialogOpen,
    playbackRange,
    effectiveBpm,
    handleBpmChange,
  ]);

  const handleStop = () => {
    manualStopRef.current = true;
    cancelPlaybackPreparation();
    clearPendingRepeatRestart();
    if (midiReloadRef.current?.isReloading) {
      midiReloadRef.current.cancelResume();
      midiReloadRef.current.request({tick: 0, resumePlayback: false});
    }
    audioElRef.current?.pause();
    if (!apiRef.current) return;
    apiRef.current.stop();
    setActiveFretNotes([]);
    setTrainer((prev) => ({...prev, completedLoops: 0}));
  };

  const handleToggleLoop = () => setIsLooping((prev) => !prev);

  const handleClearRange = () => {
    if (!apiRef.current) return;
    apiRef.current.playbackRange = null;
    setPlaybackRange(null);
  };

  const handleToggleMetronome = () => {
    if (!apiRef.current) return;
    const next = !metronomeOn;
    apiRef.current.metronomeVolume = next ? metronomeVolume : 0;
    setMetronomeOn(next);
  };

  const handleMetronomeVolumeChange = (val: number) => {
    setMetronomeVolume(val);
    if (apiRef.current && metronomeOn) {
      apiRef.current.metronomeVolume = val;
    }
  };

  const handleStartTempoTrainer = () => {
    const api = apiRef.current;
    if (!api || !isPlayerReady) return;
    prepareAudioFromGesture();
    clearPendingRepeatRestart();
    manualStopRef.current = false;

    const startSpeed = Math.min(2.5, Math.max(0.2, trainer.startBpm / Math.max(1, baseTempo)));
    setTrainer((prev) => ({...prev, enabled: true, completedLoops: 0}));
    setSpeed(startSpeed);
    api.playbackSpeed = startSpeed;
    setIsLooping(true);

    const effectiveMode: CountInMode = countInMode === 'off' ? 'always' : countInMode;
    if (countInMode === 'off') {
      setCountInMode('always');
    }
    api.countInVolume = 1;
    api.isLooping = effectiveMode !== 'always';
    api.tickPosition = playbackRange ? playbackRange.startTick : 0;
    startPlayback(api);
  };

  const handleResetTempoTrainer = () => {
    const songBpm = score?.tempo || 120;
    setTrainer({
      enabled: false,
      startBpm: Math.max(30, Math.round(songBpm * 0.7)),
      targetBpm: songBpm,
      stepBpm: 5,
      repeatEvery: 1,
      completedLoops: 0,
    });
    handleSpeedChange(1);
  };

  // SoundFont switching
  const handleSelectSoundFont = (sfId: SoundFontPresetId) => {
    const api = apiRef.current;
    if (!api) return;
    setActiveSoundFont(sfId);
    setCustomSoundFontName(null);
    setIsSwitchingSoundFont(true);
    setSoundFontProgress(0);
    setErrorBanner(null);
    rememberPlayerPreferences({soundFont: sfId});
    api.loadSoundFont(getSoundFontUrl(sfId), false);
  };

  const handleUploadCustomSoundFont = (file: File) => {
    const api = apiRef.current;
    if (!api) return;
    setIsSwitchingSoundFont(true);
    setSoundFontProgress(0);
    setErrorBanner(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        setActiveSoundFont('custom');
        setCustomSoundFontName(file.name);
        api.loadSoundFont(new Uint8Array(reader.result), false);
      }
    };
    reader.onerror = () => {
      setIsSwitchingSoundFont(false);
      setErrorBanner(`SoundFont „${file.name}“ konnte nicht gelesen werden.`);
    };
    reader.readAsArrayBuffer(file);
  };

  // Dedicated Audio-Spur / Backing Track handlers
  const handleLoadCustomAudioTrack = (file: File) => {
    const blobUrl = URL.createObjectURL(file);
    setAudioTrack({
      url: blobUrl,
      name: file.name,
      source: 'custom',
      volume: 0.85,
      muted: false,
      solo: false,
      offsetMs: 0,
    });
  };

  const handleToggleAudioTrackMute = () => {
    setAudioTrack((prev) => ({...prev, muted: !prev.muted, solo: false}));
  };

  const handleToggleAudioTrackSolo = () => {
    setAudioTrack((prev) => ({
      ...prev,
      solo: !prev.solo,
      muted: false,
    }));
  };

  const handleRemoveAudioTrack = () => {
    audioElRef.current?.pause();
    setAudioTrack({
      url: null,
      name: '',
      source: null,
      volume: 0.85,
      muted: false,
      solo: false,
      offsetMs: 0,
    });
  };

  const handleMasterVolumeChange = (val: number) => {
    setMasterVolume(val);
    setIsMasterMuted(val === 0);
    if (apiRef.current) {
      apiRef.current.masterVolume = val;
    }
  };

  const handleToggleMasterMute = () => {
    if (!apiRef.current) return;
    if (isMasterMuted) {
      const restored = masterVolume > 0 ? masterVolume : 1;
      setIsMasterMuted(false);
      setMasterVolume(restored);
      apiRef.current.masterVolume = restored;
    } else {
      setIsMasterMuted(true);
      apiRef.current.masterVolume = 0;
    }
  };

  // Track selection & mixer handlers
  const showTracks = (tracks: alphaTab.model.Track[]) => {
    if (!apiRef.current || !tracks.length) return;
    const indexes = tracks.map(track => track.index);
    setSelectedTrackIndexes(indexes);
    if (!indexes.includes(activeTrackIndex)) setActiveTrackIndex(indexes[0]);
    setActiveFretNotes([]);
    apiRef.current.renderTracks(tracks);
  };

  const handleToggleTrackVisibility = (trackIndex: number) => {
    if (!score) return;
    const visible = new Set(selectedTrackIndexes);
    if (visible.has(trackIndex)) visible.delete(trackIndex);
    else visible.add(trackIndex);
    showTracks(score.tracks.filter(track => visible.has(track.index)));
  };

  const closeMixer = () => {
    setActivePopover(null);
    const mixerButton = mixerButtonRef.current;
    (mixerButton?.getClientRects().length ? mixerButton : moreButtonRef.current)?.focus();
  };

  const toggleMixSetting = (index: number, setting: 'muted' | 'solo') => {
    setMixerState((prev) => ({
      ...prev,
      [index]: {...prev[index], [setting]: !prev[index][setting]},
    }));
  };

  const handleTrackVolumeChange = (track: alphaTab.model.Track, vol: number) => {
    if (!apiRef.current) return;
    apiRef.current.changeTrackVolume([track], vol);
    setMixerState((prev) => ({
      ...prev,
      [track.index]: {
        ...(prev[track.index] ?? {
          volume: 1,
          muted: false,
          solo: false,
          transpose: 0,
          program: track.playbackInfo.program,
        }),
        volume: vol,
      },
    }));
  };

  const handleTrackTranspose = (track: alphaTab.model.Track, semitones: number) => {
    if (!apiRef.current) return;
    const clamped = Math.max(-12, Math.min(12, semitones));
    apiRef.current.changeTrackTranspositionPitch([track], clamped);
    setMixerState((prev) => ({
      ...prev,
      [track.index]: {
        ...(prev[track.index] ?? {
          volume: 1,
          muted: false,
          solo: false,
          transpose: 0,
          program: track.playbackInfo.program,
        }),
        transpose: clamped,
      },
    }));
  };

  const handleTrackProgramChange = (track: alphaTab.model.Track, newProgram: number) => {
    const api = apiRef.current;
    if (!api) return;

    track.playbackInfo.program = newProgram;
    setMixerState((prev) => ({
      ...prev,
      [track.index]: {
        ...(prev[track.index] ?? {
          volume: 1,
          muted: false,
          solo: false,
          transpose: 0,
          program: newProgram,
        }),
        program: newProgram,
      },
    }));

    // Changing the program requires a new MIDI file. Reloading it stops the
    // player, so let the coordinator wait for `midiLoaded` before seeking back
    // and resuming – calling play() immediately would leave playback stuck.
    midiReloadRef.current?.request({
      tick: api.tickPosition,
      resumePlayback: api.playerState === 1,
    });
  };

  // Display settings handlers
  const handleLayoutChange = (mode: 'page' | 'horizontal') => {
    setLayoutMode(mode);
    rememberPlayerPreferences({layout: mode});
    const api = apiRef.current;
    if (!api) return;
    api.settings.display.layoutMode =
      mode === 'horizontal' ? alphaTab.LayoutMode.Horizontal : alphaTab.LayoutMode.Page;
    api.updateSettings();
    api.render();
  };

  const handleStaveProfileChange = (profile: StaveModeParam) => {
    setStaveProfile(profile);
    rememberPlayerPreferences({stave: profile});
    const api = apiRef.current;
    if (!api) return;
    applyStaveProfile(api.settings, profile);
    api.updateSettings();
    api.render();
  };

  const handleZoomChange = (newZoom: number) => {
    const clamped = Math.round(Math.max(0.6, Math.min(1.5, newZoom)) * 100) / 100;
    setZoom(clamped);
    rememberPlayerPreferences({zoom: clamped});
    const api = apiRef.current;
    if (!api) return;
    api.settings.display.scale = clamped;
    api.updateSettings();
    api.render();
  };

  const handleScrollModeChange = (mode: ScrollMode) => {
    setScrollMode(mode);
    rememberPlayerPreferences({scrollMode: mode});
    const api = apiRef.current;
    if (!api) return;
    api.settings.player.scrollMode = SCROLL_MODES[mode];
    api.updateSettings();
  };

  const handleToggleHeader = () => {
    // The sheet never renders the title; the checkbox only controls the
    // player's top bar.
    setShowHeader((prev) => !prev);
  };

  const handleToggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Restricted by iframe permissions
    }
  };

  const showTitle = showHeader && !embedPreviewMode;
  const embedOptions = useMemo(
    () => ({
      width: '100%',
      height: String(DEFAULT_EMBED_HEIGHT),
      layout: layoutMode,
      stave: staveProfile,
      tracks: selectedTrackIndexes.map((index) => index + 1),
      showHeader: showTitle,
      metronome: metronomeOn,
      countIn: countInMode,
      loop: isLooping,
      fretboard: showFretboard,
      speed: Math.round(speed * 100),
      soundFont: activeSoundFont === 'custom' ? undefined : activeSoundFont,
      dark: darkPreference,
    }),
    [
      layoutMode,
      staveProfile,
      selectedTrackIndexes,
      showTitle,
      metronomeOn,
      countInMode,
      isLooping,
      showFretboard,
      speed,
      activeSoundFont,
      darkPreference,
    ],
  );

  // Ready-to-paste iframe for the currently visible player state.
  const iframeSnippet = useMemo(() => {
    if (activeSlice) {
      return buildSliceIframeCode(activeSlice.id, embedOptions);
    }

    const url = new URL(`${window.location.origin}/`);
    url.searchParams.set('embed', '1');
    if (initialFileUrl) {
      url.searchParams.set('file', initialFileUrl);
    } else {
      url.searchParams.set('demo', demoId);
    }
    if (!showTitle) url.searchParams.set('header', '0');
    url.searchParams.set('layout', layoutMode);
    url.searchParams.set('stave', staveProfile);
    if (embedOptions.tracks.length) url.searchParams.set('track', embedOptions.tracks.join(','));
    if (metronomeOn) url.searchParams.set('metronome', '1');
    if (countInMode !== 'first') url.searchParams.set('countin', countInMode);
    if (isLooping) url.searchParams.set('loop', '1');
    if (showFretboard) url.searchParams.set('fretboard', '1');
    if (embedOptions.speed !== 100) url.searchParams.set('speed', String(embedOptions.speed));
    if (activeSoundFont !== 'custom') {
      url.searchParams.set('sf', activeSoundFont);
    }
    if (embedOptions.dark !== undefined) url.searchParams.set('dark', embedOptions.dark ? '1' : '0');

    return `<iframe class="tabslice-embed" src="${url.toString()}" width="100%" height="${DEFAULT_EMBED_HEIGHT}" frameborder="0" allow="autoplay; fullscreen" allowfullscreen=""></iframe>`;
  }, [
    activeSlice,
    demoId,
    initialFileUrl,
    embedOptions,
    showTitle,
    layoutMode,
    staveProfile,
    metronomeOn,
    countInMode,
    isLooping,
    showFretboard,
    activeSoundFont,
  ]);

  const shareUrl = useMemo(() => {
    if (activeSlice) return buildSliceShareUrl(activeSlice.id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('embed');
      return url.toString();
    } catch {
      return window.location.href;
    }
  }, [activeSlice]);

  // GP/MusicXML source file when one exists (server slice, remote URL or local drop)
  const gpDownload = useMemo(() => {
    if (localDraftFile) {
      return { fileName: localDraftFile.name, url: null as string | null, file: localDraftFile };
    }
    if (remoteFileUrl) {
      return {
        fileName: remoteFileName || 'Partitur.gp',
        url: remoteFileUrl,
        file: null as File | null,
      };
    }
    if (activeSlice) {
      return {
        fileName: activeSlice.fileName,
        url: `/api/slices/${encodeURIComponent(activeSlice.id)}/file`,
        file: null as File | null,
      };
    }
    return null;
  }, [localDraftFile, remoteFileUrl, remoteFileName, activeSlice]);

  const loadedSlice = activeSlice && remoteFileUrl === `/api/slices/${encodeURIComponent(activeSlice.id)}/file`
    ? activeSlice
    : null;
  const savedTitle = loadedSlice?.title.trim();
  const legacyFallback = loadedSlice && (formatNameFallback(loadedSlice.fileName) || 'Unbenannte Partitur');
  // Older uploads stored the formatted filename in the same field as a user-supplied title.
  const hasCustomTitle = loadedSlice?.hasCustomTitle
    ?? Boolean(savedTitle && savedTitle !== legacyFallback);
  const title = (hasCustomTitle ? savedTitle : '') || score?.title?.trim();
  const displayTitle = isLoadingScore ? 'Partitur wird geladen…' : title || sourceLabel;
  const displayArtist = !isLoadingScore && title ? loadedSlice?.artist?.trim() || score?.artist?.trim() : '';

  const flashCopied = (label: string) => {
    setCopiedHint(label);
    if (copiedHintTimerRef.current !== null) {
      window.clearTimeout(copiedHintTimerRef.current);
    }
    copiedHintTimerRef.current = window.setTimeout(() => {
      setCopiedHint(null);
      copiedHintTimerRef.current = null;
    }, 2000);
  };

  const copyToClipboard = async (text: string, label: string) => {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        flashCopied(label);
        return;
      }
    } catch {
      // Fall through to the legacy textarea copy
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      flashCopied(label);
    } catch {
      // Nothing else to try
    }
    document.body.removeChild(textarea);
  };

  const handleCopyLink = () => {
    void copyToClipboard(shareUrl, 'Link kopiert');
    setActivePopover(null);
  };

  const handleCopyIframe = () => {
    void copyToClipboard(iframeSnippet, 'Iframe-Code kopiert');
  };

  const handleDownloadGp = () => {
    if (!gpDownload) return;
    let href = gpDownload.url;
    let createdObjectUrl = false;
    if (!href && gpDownload.file) {
      href = URL.createObjectURL(gpDownload.file);
      createdObjectUrl = true;
    }
    if (!href) return;
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = gpDownload.fileName || 'Partitur.gp';
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    if (createdObjectUrl) {
      window.setTimeout(() => URL.revokeObjectURL(href as string), 4000);
    }
    setActivePopover(null);
  };

  useEffect(
    () => () => {
      if (copiedHintTimerRef.current !== null) {
        window.clearTimeout(copiedHintTimerRef.current);
      }
    },
    [],
  );

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const api = apiRef.current;
    if (!api || endTimeMs <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    api.timePosition = Math.round(ratio * endTimeMs);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target) setIsDraggingFile(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'mp3' || ext === 'wav' || ext === 'ogg' || ext === 'm4a') {
      handleLoadCustomAudioTrack(file);
    } else {
      loadLocalFile(file);
    }
  };

  // Active track details for Fretboard & Header
  const primaryTrack = score?.tracks[activeTrackIndex];

  const primaryTrackTuning = useMemo(() => {
    if (!primaryTrack || !primaryTrack.staves[0]) return [64, 59, 55, 50, 45, 40];
    const staff = primaryTrack.staves[0];
    if (staff.isPercussion) return [];
    const tuning = staff.stringTuning?.tunings ?? staff.tuning ?? [];
    return tuning.length > 0 ? tuning : [64, 59, 55, 50, 45, 40];
  }, [primaryTrack]);

  const visibleTrackLabel = selectedTrackIndexes.length > 1
    ? `${selectedTrackIndexes.length} Spuren`
    : primaryTrack ? getTrackName(primaryTrack) : '';

  const progressPercent = endTimeMs > 0 ? Math.min(100, (currentTimeMs / endTimeMs) * 100) : 0;
  const rangeStartPct =
    playbackRange && endTick > 0 ? Math.max(0, (playbackRange.startTick / endTick) * 100) : 0;
  const rangeWidthPct =
    playbackRange && endTick > 0
      ? Math.max(0.5, ((playbackRange.endTick - playbackRange.startTick) / endTick) * 100)
      : 0;

  return (
    <div
      ref={containerRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{colorScheme: darkSheet ? 'only dark' : 'only light'}}
      className={`tabslice-player relative flex flex-col w-full h-full overflow-hidden ${
        darkSheet ? 'bg-[#043240] text-zinc-100' : 'bg-white text-[#06475b]'
      } ${
        (isEmbedMode || embedPreviewMode) && !isFullscreen
          ? 'rounded-xl'
          : ''
      }`}
    >
      {/* Hidden synchronized HTMLAudioElement for Audio-Spur / Backing Track */}
      {audioTrack.url && (
        <audio ref={audioElRef} src={audioTrack.url} preload="auto" />
      )}

      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_EXTENSIONS}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) loadLocalFile(file);
          e.target.value = '';
        }}
      />
      <input
        ref={soundFontInputRef}
        type="file"
        accept=".sf2,.sf3"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleUploadCustomSoundFont(file);
          e.target.value = '';
        }}
      />
      <input
        ref={audioFileInputRef}
        type="file"
        accept=".mp3,.wav,.ogg,.m4a,audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleLoadCustomAudioTrack(file);
          e.target.value = '';
        }}
      />

      {showTitle && (
        <div
          className={`flex items-baseline gap-2 min-w-0 px-4 py-2.5 border-b shrink-0 ${
            darkSheet
              ? 'bg-[#032029] border-white/10'
              : 'bg-[#f6fbfc] border-[#c3e2ea]'
          }`}
        >
          <span className="text-sm font-semibold truncate">{displayTitle}</span>
          {displayArtist && (
            <span className={`text-xs truncate ${darkSheet ? 'text-zinc-300' : 'text-[#447584]'}`}>
              {displayArtist}
            </span>
          )}
        </div>
      )}

      {/* Error Banner */}
      {(errorBanner || backingAudioError) && (
        <div className="flex items-center justify-between gap-3 px-4 py-2 bg-red-50 border-b border-red-200 text-xs text-red-800 shrink-0">
          <span>{errorBanner ?? backingAudioError}</span>
          <button
            type="button"
            onClick={() => errorBanner ? setErrorBanner(null) : setBackingAudioError(null)}
            className="p-1 text-red-600 hover:text-red-900 rounded"
            aria-label="Fehlermeldung schließen"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Score Canvas: only the score scrolls, attribution stays put */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        <div
          className="flex flex-1 min-w-0 flex-col min-h-0"
          onClick={() => {
            if (activePopover) setActivePopover(null);
          }}
        >
          <div
            ref={viewportRef}
            className={`relative flex-1 min-h-0 overflow-auto score-scroll ${
              darkSheet ? 'bg-[#171717] at-surface-dark' : 'bg-white'
            }`}
          >
            {isLoadingScore && (
              <div
                className={`absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 ${
                  darkSheet ? 'bg-[#171717]/80' : 'bg-white/85'
                } backdrop-blur-[1px]`}
              >
                <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                <p className={`text-xs font-medium ${darkSheet ? 'text-zinc-300' : 'text-zinc-600'}`}>
                  Notenbild &amp; Tabulatur werden gerendert…
                </p>
              </div>
            )}

            {/* alphaTab SVG Mount Element */}
            <div
              ref={mountRef}
              className="px-2 pt-2 pb-3 sm:px-4"
            />
          </div>

          {/* Quiet alphaTab / alphaTex & SoundFont Attribution outside the scroll area */}
          {!isLoadingScore && (
            <div
              className={`shrink-0 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] border-t ${
                darkSheet
                  ? 'border-white/10 bg-[#171717] text-zinc-400'
                  : 'border-[#edf6f9] bg-white text-[#447584]'
              }`}
            >
              <span>
                Powered by{' '}
                <a
                  href="https://alphatab.net"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:underline font-medium"
                >
                  alphaTab
                </a>{' '}
                (Guitar Pro &amp; alphaTex)
              </span>
              <span>Klick: springen · Ziehen: A–B-Auswahl</span>
            </div>
          )}
        </div>

        {/* Drag & Drop Overlay (Guitar Pro OR MP3/WAV Audio-Spur) */}
        {isDraggingFile && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-blue-600/12 backdrop-blur-[2px] border-2 border-dashed border-blue-600 m-2 rounded-xl pointer-events-none">
            <div className="bg-white/95 text-zinc-900 px-6 py-5 rounded-xl shadow-lg border border-zinc-200 flex flex-col items-center gap-2 text-center">
              <Upload className="w-6 h-6 text-blue-600" />
              <p className="text-sm font-semibold">Guitar-Pro-Datei oder Audio-Spur ablegen</p>
              <p className="text-xs text-zinc-500">
                .gp, .gp3–.gp8, .gpx, MusicXML, .tex — oder MP3/WAV/OGG als Backing-Track
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Live Fretboard Visualizer */}
      {showFretboard && primaryTrack && (
        <FretboardVisualizer
          tuning={primaryTrackTuning}
          trackName={getTrackName(primaryTrack)}
          isPercussion={Boolean(primaryTrack.staves[0]?.isPercussion)}
          activeNotes={activeFretNotes}
          capo={primaryTrack.staves[0]?.capo ?? 0}
        />
      )}

      <div className={`@container/transport relative text-zinc-100 border-t border-white/10 shrink-0 select-none pb-[env(safe-area-inset-bottom)] [color-scheme:dark] ${
        darkSheet ? 'bg-[#032029]' : 'bg-[#06475b]'
      }`}>
        {activePopover === 'mixer' && score && (
          <section
            ref={dockPanelRef}
            id="tabslice-mixer"
            aria-labelledby="tabslice-mixer-title"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              closeMixer();
            }}
            className="absolute bottom-full right-2 mb-2 w-[370px] max-w-[calc(100%-1rem)] max-h-[min(72dvh,34rem)] flex flex-col bg-[#043240] border border-white/15 rounded-xl shadow-lg overflow-hidden z-30"
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/10">
              <h2 id="tabslice-mixer-title" className="text-sm font-semibold">Spuren &amp; Mixer</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActivePopover('sound')}
                  className="px-2 py-1 text-xs text-blue-200 hover:bg-white/10 rounded"
                >
                  SoundFont
                </button>
                <button
                  type="button"
                  onClick={closeMixer}
                  className="p-1 text-zinc-300 hover:text-white rounded"
                  aria-label="Spuren und Mixer schließen"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-white/8 score-scroll">
              <div className="flex items-center gap-3 px-4 py-2.5">
                <button
                  type="button"
                  onClick={handleToggleMasterMute}
                  className="p-1.5 hover:bg-white/10 rounded"
                  aria-label={isMasterMuted ? 'Ton einschalten' : 'Stummschalten'}
                >
                  {isMasterMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <span className="text-xs font-medium">Gesamtlautstärke</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMasterMuted ? 0 : masterVolume}
                  onChange={(e) => handleMasterVolumeChange(parseFloat(e.target.value))}
                  className="dock-range min-w-0 flex-1"
                  aria-label="Gesamtlautstärke"
                />
              </div>
              {/* Dedicated Audio-Spur / Backing-Track Row */}
              <div className="px-4 py-3 bg-white/[0.025] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileAudio className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <span className="text-xs font-semibold text-zinc-100 truncate">
                      {audioTrack.url ? audioTrack.name : 'Audio-Spur (Backing-Track)'}
                    </span>
                    {audioTrack.source === 'embedded' && embeddedSyncPointCount > 0 && (
                      <span
                        className="text-[9px] font-mono px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-300 shrink-0"
                        title={`${embeddedSyncPointCount} Synchronpunkte aus der Guitar-Pro-Datei werden zur Ausrichtung verwendet`}
                      >
                        GP-Sync
                      </span>
                    )}
                  </div>
                  {audioTrack.url ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={handleToggleAudioTrackSolo}
                        className={`w-6 h-6 text-[11px] font-mono font-semibold rounded transition-colors ${
                          audioTrack.solo
                            ? 'bg-amber-500 text-zinc-950'
                            : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                        }`}
                        title="Audio-Spur Solo (schaltet MIDI-Spuren stumm)"
                      >
                        S
                      </button>
                      <button
                        type="button"
                        onClick={handleToggleAudioTrackMute}
                        className={`w-6 h-6 text-[11px] font-mono font-semibold rounded transition-colors ${
                          audioTrack.muted
                            ? 'bg-red-500 text-white'
                            : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                        }`}
                        title="Audio-Spur stummschalten"
                      >
                        M
                      </button>
                      <button
                        type="button"
                        onClick={handleRemoveAudioTrack}
                        className="w-6 h-6 rounded bg-white/8 text-zinc-400 hover:text-white hover:bg-white/15 flex items-center justify-center"
                        title="Audio-Spur entfernen"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => audioFileInputRef.current?.click()}
                      className="px-2.5 py-1 text-[11px] font-medium text-blue-300 bg-blue-600/20 hover:bg-blue-600/30 rounded-md transition-colors whitespace-nowrap"
                    >
                      + MP3/WAV laden
                    </button>
                  )}
                </div>

                {audioTrack.url ? (
                  <div className="space-y-1.5 pl-5">
                    <div className="flex items-center gap-2">
                      <Volume2 className="w-3 h-3 text-zinc-500 shrink-0" />
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={audioTrack.volume}
                        onChange={(e) => {
                           setAudioTrack((prev) => ({
                            ...prev,
                            volume: parseFloat(e.target.value),
                            muted: false,
                          }));
                        }}
                        className="dock-range flex-1"
                        aria-label="Lautstärke Audio-Spur"
                      />
                      <span className="text-[10px] font-mono tabular-nums text-zinc-300 w-8 text-right">
                        {Math.round(audioTrack.volume * 100)}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-zinc-400">
                      <span>Sync-Versatz</span>
                      <div className="flex items-center gap-1 font-mono tabular-nums">
                        <button
                          type="button"
                          onClick={() =>
                            setAudioTrack((prev) => ({
                              ...prev,
                              offsetMs: prev.offsetMs - 50,
                            }))
                          }
                          className="px-1.5 py-0.5 rounded bg-white/8 hover:bg-white/15 text-zinc-200"
                        >
                          -50ms
                        </button>
                        <span className="w-14 text-center text-zinc-300">
                          {audioTrack.offsetMs >= 0
                            ? `+${audioTrack.offsetMs}ms`
                            : `${audioTrack.offsetMs}ms`}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAudioTrack((prev) => ({
                              ...prev,
                              offsetMs: prev.offsetMs + 50,
                            }))
                          }
                          className="px-1.5 py-0.5 rounded bg-white/8 hover:bg-white/15 text-zinc-200"
                        >
                          +50ms
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Notation / MIDI Instrument Tracks */}
              <div className="px-4 py-2 space-y-2 text-[11px] text-zinc-300">
                <div className="flex items-center justify-between gap-2">
                  <span>
                    {trackDisplayMode === 'active' && score.tracks.length > 1
                      ? 'Eine Spur anzeigen · M: Stumm · S: Solo'
                      : 'Häkchen: sichtbar · M: Stumm · S: Solo'}
                  </span>
                  {score.tracks.length > 1 && trackDisplayMode === 'multi' && (
                    <button type="button" onClick={() => showTracks(score.tracks)} className="text-blue-200 hover:text-white whitespace-nowrap">
                      Alle anzeigen
                    </button>
                  )}
                </div>
                {score.tracks.length > 1 && (
                  <div
                    role="group"
                    aria-label="Spuransicht"
                    className="grid grid-cols-2 gap-1 p-1 bg-black/30 rounded-lg"
                  >
                    <button
                      type="button"
                      aria-pressed={trackDisplayMode === 'active'}
                      title="Nur die aktive Spur anzeigen (Guitar-Pro-Ansicht)"
                      onClick={() => {
                        setTrackDisplayMode('active');
                        if (primaryTrack && selectedTrackIndexes.length > 1) showTracks([primaryTrack]);
                      }}
                      className={`py-1 px-2 rounded-md font-medium transition-colors ${
                        trackDisplayMode === 'active'
                          ? 'bg-blue-600 text-white'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                    >
                      Aktive Spur
                    </button>
                    <button
                      type="button"
                      aria-pressed={trackDisplayMode === 'multi'}
                      title="Spuren per Häkchen ein- und ausblenden"
                      onClick={() => setTrackDisplayMode('multi')}
                      className={`py-1 px-2 rounded-md font-medium transition-colors ${
                        trackDisplayMode === 'multi'
                          ? 'bg-blue-600 text-white'
                          : 'text-zinc-300 hover:text-white'
                      }`}
                    >
                      Mehrere Spuren
                    </button>
                  </div>
                )}
              </div>
              {score.tracks.map((track) => {
                const name = getTrackName(track);
                const isVisible = selectedTrackIndexes.includes(track.index);
                const isPerc = Boolean(track.staves[0]?.isPercussion);
                const state = mixerState[track.index] ?? {
                  volume: 1,
                  muted: false,
                  solo: false,
                  transpose: 0,
                  program: track.playbackInfo.program,
                };
                const hasKnownPreset = INSTRUMENT_PRESETS.some(
                  (p) => p.program === state.program,
                );

                return (
                  <div
                    key={track.index}
                    className="px-4 py-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex min-w-0 cursor-pointer items-center gap-2 has-disabled:cursor-default">
                        {trackDisplayMode === 'active' && score.tracks.length > 1 ? (
                          <input
                            type="radio"
                            name="tabslice-active-track"
                            checked={track.index === activeTrackIndex}
                            onChange={() => showTracks([track])}
                            className="h-4 w-4 shrink-0 accent-blue-400"
                            aria-label={`${name} als aktive Spur anzeigen`}
                          />
                        ) : (
                          <input
                            type="checkbox"
                            checked={isVisible}
                            disabled={isVisible && selectedTrackIndexes.length === 1}
                            onChange={() => handleToggleTrackVisibility(track.index)}
                            className="h-4 w-4 shrink-0 accent-blue-400"
                          />
                        )}
                        <span className="truncate text-xs font-medium" title={name}>{name}</span>
                      </label>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleMixSetting(track.index, 'solo')}
                          className={`w-6 h-6 text-[11px] font-mono font-semibold rounded transition-colors ${
                            state.solo
                              ? 'bg-amber-500 text-zinc-950'
                              : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                          }`}
                          aria-label={`${name}: Solo`}
                          title={`${name}: Solo`}
                          aria-pressed={state.solo}
                        >
                          S
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleMixSetting(track.index, 'muted')}
                          className={`w-6 h-6 text-[11px] font-mono font-semibold rounded transition-colors ${
                            state.muted
                              ? 'bg-red-500 text-white'
                              : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                          }`}
                          aria-label={`${name}: Stumm`}
                          title={`${name}: Stummschaltung ${state.muted ? 'aufheben' : 'aktivieren'}`}
                          aria-pressed={state.muted}
                        >
                          M
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 pl-5">
                      <div className="flex items-center gap-2 flex-1">
                        <Volume2 className="w-3 h-3 text-zinc-500 shrink-0" />
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          value={state.volume}
                          onChange={(e) =>
                            handleTrackVolumeChange(track, parseFloat(e.target.value))
                          }
                          className="dock-range flex-1"
                          aria-label={`Lautstärke ${name}`}
                        />
                        <span className="text-[10px] font-mono tabular-nums text-zinc-400 w-8 text-right">
                          {Math.round(state.volume * 100)}%
                        </span>
                      </div>

                      {!isPerc && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleTrackTranspose(track, state.transpose - 1)}
                            className="w-5 h-5 rounded bg-white/8 hover:bg-white/15 text-xs text-zinc-200 flex items-center justify-center"
                            title="1 Halbton tiefer"
                          >
                            -
                          </button>
                          <span className="text-[10px] font-mono tabular-nums text-zinc-300 w-7 text-center">
                            {state.transpose > 0 ? `+${state.transpose}` : state.transpose}st
                          </span>
                          <button
                            type="button"
                            onClick={() => handleTrackTranspose(track, state.transpose + 1)}
                            className="w-5 h-5 rounded bg-white/8 hover:bg-white/15 text-xs text-zinc-200 flex items-center justify-center"
                            title="1 Halbton höher"
                          >
                            +
                          </button>
                        </div>
                      )}
                    </div>

                    {!isPerc && (
                      <div className="pl-5 pt-0.5">
                        <select
                          value={state.program}
                          onChange={(e) =>
                            handleTrackProgramChange(track, parseInt(e.target.value, 10))
                          }
                          className="w-full px-2 py-1 text-[11px] bg-black/35 border border-white/10 rounded-md text-zinc-200 focus:outline-none focus:border-blue-500"
                          aria-label={`Instrumentensound für ${name}`}
                        >
                          {!hasKnownPreset && (
                            <option value={state.program}>
                              Original-Instrument (GM #{state.program})
                            </option>
                          )}
                          {INSTRUMENT_PRESETS.map((preset) => (
                            <option key={preset.program} value={preset.program}>
                              {preset.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Metronome Channel Row in Mixer */}
              <div className="px-4 py-2.5 space-y-2 bg-white/[0.015]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MetronomeIcon className="w-3.5 h-3.5 text-zinc-400" />
                    <span className="text-xs font-medium text-zinc-200">Metronom</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleToggleMetronome}
                    className={`w-6 h-6 text-[11px] font-mono font-semibold rounded transition-colors ${
                      !metronomeOn
                        ? 'bg-red-500 text-white'
                        : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                    }`}
                    title={metronomeOn ? 'Metronom stummschalten' : 'Metronom aktivieren'}
                  >
                    M
                  </button>
                </div>
                <div className="flex items-center gap-2 pl-5">
                  <Volume2 className="w-3 h-3 text-zinc-500 shrink-0" />
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={metronomeVolume}
                    onChange={(e) => handleMetronomeVolumeChange(parseFloat(e.target.value))}
                    className="dock-range flex-1"
                    aria-label="Metronom-Lautstärke"
                  />
                  <span className="text-[10px] font-mono tabular-nums text-zinc-400 w-8 text-right">
                    {Math.round(metronomeVolume * 100)}%
                  </span>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Popover: Direct BPM Input, Tempo, Count-In Mode & Tempo-Trainer */}
        {activePopover === 'speed' && (
          <div
            className="absolute bottom-full left-2 mb-2 w-[330px] max-w-[calc(100%-1rem)] max-h-[min(72dvh,34rem)] overflow-y-auto overscroll-contain score-scroll bg-[#043240] border border-white/15 rounded-xl shadow-lg p-4 space-y-4 z-30"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="grid grid-cols-2 gap-1 p-1 bg-black/35 rounded-lg flex-1">
                <button
                  type="button"
                  onClick={() => setTempoTab('tempo')}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    tempoTab === 'tempo'
                      ? 'bg-blue-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Tempo &amp; BPM
                </button>
                <button
                  type="button"
                  onClick={() => setTempoTab('trainer')}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                    tempoTab === 'trainer'
                      ? 'bg-blue-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <TrendingUp className="w-3.5 h-3.5" />
                  Tempo-Trainer
                </button>
              </div>
              <button
                type="button"
                onClick={() => setActivePopover(null)}
                className="p-1 text-zinc-400 hover:text-white rounded shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {tempoTab === 'tempo' ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-400">Tempo (BPM)</span>
                    <button
                      type="button"
                      onClick={() => handleSpeedChange(1)}
                      className="text-blue-400 hover:text-blue-300 font-mono tabular-nums"
                    >
                      Original: {baseTempo} BPM (100%)
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleBpmChange(effectiveBpm - 5)}
                      className="px-2.5 h-9 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-mono tabular-nums text-zinc-200 shrink-0"
                    >
                      -5
                    </button>
                    <div className="relative flex-1">
                      <input
                        type="number"
                        min={20}
                        max={320}
                        value={bpmInputText}
                        onChange={(e) => {
                          setBpmInputText(e.target.value);
                          const parsed = parseInt(e.target.value, 10);
                          if (Number.isFinite(parsed) && parsed >= 20 && parsed <= 320) {
                            handleBpmChange(parsed);
                          }
                        }}
                        onBlur={() => setBpmInputText(String(effectiveBpm))}
                        className="w-full h-9 pl-3 pr-12 rounded-lg bg-black/40 border border-white/15 text-sm font-mono font-semibold tabular-nums text-white focus:outline-none focus:border-blue-500"
                        aria-label="Tempo in BPM"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-zinc-400 pointer-events-none">
                        BPM
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleBpmChange(effectiveBpm + 5)}
                      className="px-2.5 h-9 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-mono tabular-nums text-zinc-200 shrink-0"
                    >
                      +5
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-400">Geschwindigkeit</span>
                    <span className="font-mono tabular-nums text-blue-400">
                      {Math.round(speed * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={2}
                    step={0.05}
                    value={Math.min(2, Math.max(0.25, speed))}
                    onChange={(e) => handleSpeedChange(parseFloat(e.target.value))}
                    className="dock-range w-full"
                    aria-label="Wiedergabegeschwindigkeit"
                  />
                  <div className="grid grid-cols-4 gap-1.5">
                    {SPEED_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleSpeedChange(preset)}
                        className={`py-1 text-[11px] font-mono tabular-nums rounded-md transition-colors ${
                          Math.abs(speed - preset) < 0.015
                            ? 'bg-blue-600 text-white font-semibold'
                            : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                        }`}
                      >
                        {Math.round(preset * 100)}%
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-white/10">
                  <span className="block text-[11px] text-zinc-400">Einzähler (Count-in)</span>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-black/35 rounded-lg">
                    {(
                      [
                        ['off', 'Aus'],
                        ['first', '1× Start'],
                        ['always', 'Jeder Loop'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setCountInMode(key)}
                        className={`py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                          countInMode === key
                            ? 'bg-blue-600 text-white'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Steigert das Tempo automatisch nach jeder Loop-Wiederholung. Ziehe im Notenblatt einen A–B-Bereich auf oder trainiere das ganze Stück.
                </p>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      Start-BPM ({Math.round((trainer.startBpm / baseTempo) * 100)}%)
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={300}
                      value={trainer.startBpm}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        if (Number.isFinite(val)) {
                          setTrainer((prev) => ({
                            ...prev,
                            startBpm: Math.max(20, Math.min(300, val)),
                          }));
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/15 text-xs font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      Ziel-BPM ({Math.round((trainer.targetBpm / baseTempo) * 100)}%)
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={320}
                      value={trainer.targetBpm}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        if (Number.isFinite(val)) {
                          setTrainer((prev) => ({
                            ...prev,
                            targetBpm: Math.max(20, Math.min(320, val)),
                          }));
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/15 text-xs font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      Steigerung (+BPM)
                    </label>
                    <div className="grid grid-cols-3 gap-1">
                      {[2, 5, 10].map((step) => (
                        <button
                          key={step}
                          type="button"
                          onClick={() => setTrainer((prev) => ({...prev, stepBpm: step}))}
                          className={`py-1.5 text-[11px] font-mono tabular-nums rounded-md transition-colors ${
                            trainer.stepBpm === step
                              ? 'bg-blue-600 text-white font-semibold'
                              : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                          }`}
                        >
                          +{step}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Alle N Loops</label>
                    <div className="grid grid-cols-3 gap-1">
                      {[1, 2, 4].map((rep) => (
                        <button
                          key={rep}
                          type="button"
                          onClick={() => setTrainer((prev) => ({...prev, repeatEvery: rep}))}
                          className={`py-1.5 text-[11px] font-mono tabular-nums rounded-md transition-colors ${
                            trainer.repeatEvery === rep
                              ? 'bg-blue-600 text-white font-semibold'
                              : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                          }`}
                        >
                          {rep}×
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={countInMode === 'always'}
                    onChange={(e) => setCountInMode(e.target.checked ? 'always' : 'first')}
                    className="accent-blue-500 rounded"
                  />
                  Einzähler vor jeder Wiederholung (neues Tempo vorhören)
                </label>

                {trainer.enabled && (
                  <div className="px-3 py-2 rounded-lg bg-blue-600/15 border border-blue-500/30 text-[11px] font-mono tabular-nums text-blue-200 flex items-center justify-between">
                    <span>Aktiv · Durchlauf {trainer.completedLoops + 1}</span>
                    <span>
                      {effectiveBpm} / {trainer.targetBpm} BPM
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!isPlayerReady}
                    onClick={handleStartTempoTrainer}
                    className="flex-1 py-2 px-3 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:bg-white/10 disabled:text-zinc-500 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {trainer.enabled ? 'Neu starten' : 'Trainer starten'}
                  </button>
                  <button
                    type="button"
                    onClick={handleResetTempoTrainer}
                    className="py-2 px-3 text-xs font-medium text-zinc-300 bg-white/8 hover:bg-white/15 rounded-lg transition-colors whitespace-nowrap"
                  >
                    Reset
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activePopover === 'sound' && (
          <section
            ref={dockPanelRef}
            id="tabslice-mixer"
            aria-label="SoundFont"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              closeMixer();
            }}
            className="absolute bottom-full right-2 mb-2 w-80 max-w-[calc(100%-1rem)] bg-[#043240] border border-white/15 rounded-xl shadow-lg p-4 space-y-4 z-30 max-h-[72dvh] overflow-y-auto score-scroll"
          >
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setActivePopover('mixer')}
                className="text-xs font-medium text-blue-200 hover:text-white"
              >
                ← Mixer
              </button>
              <button
                type="button"
                onClick={closeMixer}
                className="p-1 text-zinc-400 hover:text-white rounded"
                aria-label="SoundFont-Auswahl schließen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* SoundFont Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-zinc-300 font-medium">
                  <AudioLines className="w-3.5 h-3.5 text-blue-400" />
                  SoundFont
                </span>
                {isSwitchingSoundFont && (
                  <span className="font-mono tabular-nums text-blue-400">
                    Lädt {soundFontProgress}%
                  </span>
                )}
              </div>
              <div className="space-y-1">
                {SOUNDFONT_OPTIONS.map((sf) => {
                  const isSelected = activeSoundFont === sf.id;
                  return (
                    <button
                      key={sf.id}
                      type="button"
                      onClick={() => handleSelectSoundFont(sf.id)}
                      className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-left transition-colors ${
                        isSelected
                          ? 'bg-blue-600/25 border border-blue-500/50 text-white'
                          : 'bg-white/5 border border-transparent text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      <span className="text-xs font-medium">{sf.name}</span>
                      <span className="text-[10px] font-mono tabular-nums text-zinc-400">
                        {sf.hint}
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => soundFontInputRef.current?.click()}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-[11px] transition-colors ${
                    activeSoundFont === 'custom'
                      ? 'bg-blue-600/25 border border-blue-500/50 text-white'
                      : 'bg-white/5 border border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/10'
                  }`}
                >
                  <span className="truncate">
                    {customSoundFontName
                      ? `Eigener: ${customSoundFontName}`
                      : 'Eigene .sf2 / .sf3 Datei laden…'}
                  </span>
                  <Upload className="w-3 h-3 shrink-0 ml-2" />
                </button>
              </div>
            </div>
          </section>
        )}

        {activePopover === 'view' && (
          <section
            ref={dockPanelRef}
            tabIndex={-1}
            aria-label="Ansicht"
            className="absolute bottom-full right-2 mb-2 w-80 max-w-[calc(100%-1rem)] bg-[#043240] border border-white/15 rounded-xl shadow-lg p-4 space-y-4 z-30 max-h-[72dvh] overflow-y-auto score-scroll"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Ansicht</h2>
              <button
                type="button"
                onClick={() => setActivePopover(null)}
                className="p-1 text-zinc-300 hover:text-white rounded"
                aria-label="Ansicht schließen"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              {/* Layout */}
              <div className="space-y-1.5">
                <span className="block text-[11px] text-zinc-400">Layout</span>
                <div role="group" aria-label="Layout" className="grid grid-cols-2 gap-1 p-1 bg-black/30 rounded-lg">
                  <button
                    type="button"
                    aria-pressed={layoutMode === 'page'}
                    onClick={() => handleLayoutChange('page')}
                    className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                      layoutMode === 'page'
                        ? 'bg-blue-600 text-white'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    Seite
                  </button>
                  <button
                    type="button"
                    aria-pressed={layoutMode === 'horizontal'}
                    onClick={() => handleLayoutChange('horizontal')}
                    className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                      layoutMode === 'horizontal'
                        ? 'bg-blue-600 text-white'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    Horizontal
                  </button>
                </div>
              </div>

              {/* Stave Profile */}
              <div className="space-y-1.5">
                <span className="block text-[11px] text-zinc-400">Notenformat</span>
                <div role="group" aria-label="Notenformat" className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['default', 'Automatisch'],
                      ['scoretab', 'Noten + Tab'],
                      ['tab', 'Nur Tabulatur'],
                      ['score', 'Nur Noten'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={staveProfile === key}
                      onClick={() => handleStaveProfileChange(key)}
                      className={`py-1.5 px-2 text-xs rounded-md transition-colors ${
                        staveProfile === key
                          ? 'bg-blue-600 text-white font-medium'
                          : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Zoom */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">Zoom</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {Math.round(zoom * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={1.5}
                  step={0.05}
                  value={zoom}
                  onChange={(e) => handleZoomChange(parseFloat(e.target.value))}
                  className="dock-range w-full"
                  aria-label="Zoomfaktor"
                />
              </div>

              {/* Auto-scroll */}
              <div className="space-y-1.5">
                <span className="block text-[11px] text-zinc-400">Auto-Scroll</span>
                <div role="group" aria-label="Auto-Scroll" className="grid grid-cols-3 gap-1 p-1 bg-black/30 rounded-lg">
                  {(
                    [
                      ['continuous', 'Fließend'],
                      ['offscreen', 'Seite'],
                      ['off', 'Aus'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={scrollMode === key}
                      onClick={() => handleScrollModeChange(key)}
                      className={`py-1 text-[11px] font-medium rounded-md transition-colors ${
                        scrollMode === key
                          ? 'bg-white/15 text-white'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 pt-2 border-t border-white/10 text-xs">
                Farbschema
                <select
                  value={darkPreference === undefined ? 'auto' : darkPreference ? 'dark' : 'light'}
                  onChange={(e) => {
                    const value = e.target.value;
                    const dark = value === 'auto' ? undefined : value === 'dark';
                    setDarkPreference(dark);
                    rememberPlayerPreferences({dark});
                  }}
                  className="rounded-md border border-white/15 bg-[#032029] px-2 py-1.5 text-zinc-100 [color-scheme:dark]"
                >
                  <option value="auto">Automatisch</option>
                  <option value="light">Hell</option>
                  <option value="dark">Dunkel</option>
                </select>
              </label>
              <div className="space-y-2 border-t border-white/10 pt-3">
                {!embedPreviewMode && (
                  <label className="flex items-center justify-between gap-3 text-xs text-zinc-200">
                    Titel anzeigen
                    <input type="checkbox" checked={showHeader} onChange={handleToggleHeader} className="accent-blue-400" />
                  </label>
                )}
                <label className="flex items-center justify-between gap-3 text-xs text-zinc-200">
                  <span className="inline-flex items-center gap-1.5">
                    <Guitar className="w-3.5 h-3.5" />
                    Live-Griffbrett anzeigen
                  </span>
                  <input
                    type="checkbox"
                    checked={showFretboard}
                    onChange={(e) => setShowFretboard(e.target.checked)}
                    className="accent-blue-400"
                  />
                </label>
              </div>
            </div>
          </section>
        )}

        {/* Popover: Soundslice-style context menu (compact controls + sharing) */}
        {activePopover === 'menu' && (
          <section
            ref={dockPanelRef}
            tabIndex={-1}
            aria-label="Optionen"
            className="absolute bottom-full right-2 mb-2 w-64 max-w-[calc(100%-1rem)] bg-[#043240] border border-white/15 rounded-xl shadow-lg z-30 overflow-hidden flex flex-col max-h-[72dvh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/10 shrink-0">
              <span className="text-xs font-semibold text-zinc-100">Optionen</span>
              <button
                type="button"
                onClick={() => {
                  setActivePopover(null);
                  moreButtonRef.current?.focus();
                }}
                className="p-1 text-zinc-400 hover:text-white rounded"
                aria-label="Menü schließen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="py-1.5 overflow-y-auto score-scroll">
              <div className="border-b border-white/10 pb-1.5 @min-[34rem]/transport:hidden">
                <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
                  Player
                </div>
                <DockMenuRow
                  icon={<RotateCcw className="w-3.5 h-3.5" />}
                  label="An den Anfang"
                  onClick={() => {
                    handleStop();
                    setActivePopover(null);
                  }}
                />
                <DockMenuRow
                  icon={<Repeat className="w-3.5 h-3.5" />}
                  label="Schleife"
                  active={isLooping}
                  onClick={handleToggleLoop}
                />
                <DockMenuRow
                  icon={<MetronomeIcon className="w-3.5 h-3.5" />}
                  label="Metronom"
                  active={metronomeOn}
                  onClick={handleToggleMetronome}
                />
                {score && (
                  <DockMenuRow
                    icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                    label="Spuren & Mixer"
                    hint={visibleTrackLabel}
                    onClick={() => setActivePopover('mixer')}
                  />
                )}
                <DockMenuRow
                  icon={<Rows3 className="w-3.5 h-3.5" />}
                  label="Ansicht"
                  onClick={() => setActivePopover('view')}
                />
              </div>
              {playbackRange && (
                <div className="border-b border-white/10 @min-[40rem]/transport:hidden">
                  <DockMenuRow
                    icon={<X className="w-3.5 h-3.5" />}
                    label="A–B-Auswahl aufheben"
                    onClick={handleClearRange}
                  />
                </div>
              )}
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-400">
                Teilen
              </div>
              <DockMenuRow
                icon={<Code2 className="w-3.5 h-3.5" />}
                label="Iframe-Code"
                hint="Zum Einbetten kopieren"
                trailing={<span className="text-[10px] font-mono text-zinc-500">HTML</span>}
                onClick={() => {
                  setActivePopover(null);
                  setShareDialogOpen(true);
                }}
              />
              <DockMenuRow
                icon={<Link2 className="w-3.5 h-3.5" />}
                label="Link kopieren"
                hint={copiedHint === 'Link kopiert' ? 'In die Zwischenablage kopiert' : undefined}
                trailing={
                  copiedHint === 'Link kopiert' ? (
                    <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  ) : undefined
                }
                onClick={handleCopyLink}
              />
              <div className="mt-1.5 border-t border-white/10 px-3 pt-2 pb-1 text-[10px] uppercase tracking-wider text-zinc-400">
                Partitur
              </div>
              <DockMenuRow
                icon={<FolderOpen className="w-3.5 h-3.5" />}
                label="Datei öffnen"
                onClick={() => {
                  setActivePopover(null);
                  fileInputRef.current?.click();
                }}
              />
              {gpDownload && (
                <DockMenuRow
                  icon={<Download className="w-3.5 h-3.5" />}
                  label="Quelldatei herunterladen"
                  onClick={handleDownloadGp}
                />
              )}
              <DockMenuRow
                icon={<Printer className="w-3.5 h-3.5" />}
                label="Partitur drucken"
                onClick={() => {
                  setActivePopover(null);
                  apiRef.current?.print();
                }}
              />
              {!isEmbedMode && localDraftFile && onPublishLocalFile && (
                <DockMenuRow
                  icon={<CloudUpload className="w-3.5 h-3.5" />}
                  label="Als Forum-Link speichern"
                  onClick={() => {
                    setActivePopover(null);
                    onPublishLocalFile(localDraftFile);
                  }}
                />
              )}
              {!isEmbedMode && onToggleEmbedPreview && (
                <DockMenuRow
                  icon={<Code2 className="w-3.5 h-3.5" />}
                  label="Iframe-Vorschau"
                  active={embedPreviewMode}
                  onClick={() => {
                    setActivePopover(null);
                    onToggleEmbedPreview();
                  }}
                />
              )}
            </div>
          </section>
        )}

        {/* Full-Width Interactive Progress Scrubber */}
        <div
          onClick={handleSeekBarClick}
          className="relative h-2 w-full bg-white/10 cursor-pointer"
          role="slider"
          aria-label="Wiedergabeposition"
          aria-valuemin={0}
          aria-valuemax={Math.round(endTimeMs / 1000)}
          aria-valuenow={Math.round(currentTimeMs / 1000)}
        >
          {playbackRange && (
            <div
              className="absolute top-0 bottom-0 bg-amber-400/45 border-x border-amber-300"
              style={{left: `${rangeStartPct}%`, width: `${rangeWidthPct}%`}}
            />
          )}
          <div
            className="absolute top-0 bottom-0 left-0 bg-blue-500 transition-[width] duration-75"
            style={{width: `${progressPercent}%`}}
          />
        </div>

        {/* Main Transport Controls Row */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 px-2 py-1.5 @min-[34rem]/transport:gap-x-3 sm:px-3">
          <div className="flex items-center gap-0.5 sm:gap-1">
            <button
              type="button"
              onClick={handlePlayPause}
              disabled={!isPlayerReady}
              className={`w-9 h-9 rounded-full mr-1 flex items-center justify-center transition-colors shrink-0 ${
                isPlayerReady
                  ? 'bg-white hover:bg-[#d7ecf2] text-[#06475b]'
                  : 'bg-white/15 text-zinc-300 cursor-wait'
              }`}
              title={
                isPlayerReady
                  ? isPreparingPlayback
                    ? 'Begleitspur lädt …'
                    : isPlaying ? 'Pause (Leertaste)' : 'Abspielen (Leertaste)'
                  : `SoundFont lädt (${soundFontProgress}%)`
              }
              aria-label={isPreparingPlayback ? 'Wiedergabestart abbrechen' : isPlaying ? 'Pause' : 'Abspielen'}
            >
              {isPreparingPlayback ? (
                <span className="w-4 h-4 rounded-full border-2 border-current border-r-transparent animate-spin" aria-hidden="true" />
              ) : isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={handleStop}
              className="w-9 h-9 rounded-lg hidden @min-[34rem]/transport:flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              title="An den Anfang"
              aria-label="An den Anfang"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleToggleLoop}
              className={`w-9 h-9 rounded-lg hidden @min-[34rem]/transport:flex items-center justify-center transition-colors shrink-0 ${
                isLooping
                  ? 'bg-blue-600/25 text-blue-400 hover:bg-blue-600/35'
                  : 'text-zinc-300 hover:text-white hover:bg-white/10'
              }`}
              title="Schleife ein/aus (L)"
              aria-label="Schleife"
              aria-pressed={isLooping}
            >
              <Repeat className="w-4 h-4" />
            </button>

            {playbackRange && (
              <button
                type="button"
                onClick={handleClearRange}
                className="hidden @min-[40rem]/transport:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-amber-300 hover:text-amber-200 bg-amber-500/15 rounded-md whitespace-nowrap shrink-0"
                title="A–B-Auswahl aufheben (Esc)"
              >
                A–B
                <X className="w-3 h-3" />
              </button>
            )}

            <div className="hidden @min-[26rem]/transport:flex px-1 items-center gap-1 text-[11px] font-mono tabular-nums text-zinc-300 whitespace-nowrap shrink-0">
              <span>{formatTime(currentTimeMs)}</span>
              <span className="text-zinc-400">/</span>
              <span className="text-zinc-400">{formatTime(endTimeMs)}</span>
            </div>

            <div className={`flex h-8 shrink-0 items-center gap-1 rounded-md @min-[26rem]/transport:pr-1 ${
                activePopover === 'speed' || trainer.enabled || Math.abs(speed - 1) > 0.01
                  ? 'bg-white/15 text-white'
                  : 'bg-black/25 text-zinc-100'
              }`}>
              <button
                type="button"
                onClick={() => setActivePopover((prev) => (prev === 'speed' ? null : 'speed'))}
                className="flex h-full items-center gap-1 whitespace-nowrap rounded-l-md px-2 font-mono text-xs font-semibold tabular-nums hover:bg-white/10"
                title="Tempo, Einzähler und Tempo-Trainer"
                aria-label={`Tempo: ${effectiveBpm} BPM`}
                aria-expanded={activePopover === 'speed'}
              >
                {trainer.enabled && <TrendingUp className="hidden sm:block w-3.5 h-3.5 text-blue-400" />}
                {effectiveBpm} BPM
              </button>
              <div className="hidden @min-[26rem]/transport:flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleBpmChange(effectiveBpm - 1)}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 hover:bg-white/25"
                  title="1 BPM langsamer"
                  aria-label="1 BPM langsamer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleBpmChange(effectiveBpm + 1)}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 hover:bg-white/25"
                  title="1 BPM schneller"
                  aria-label="1 BPM schneller"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handleToggleMetronome}
              className={`w-9 h-9 rounded-lg hidden @min-[34rem]/transport:flex items-center justify-center transition-colors shrink-0 ${
                metronomeOn
                  ? 'bg-blue-600/25 text-blue-300 hover:bg-blue-600/35'
                  : 'text-zinc-300 hover:text-white hover:bg-white/10'
              }`}
              title="Metronom ein/aus (M)"
              aria-label="Metronom"
              aria-pressed={metronomeOn}
            >
              <MetronomeIcon
                className="w-4 h-4 shrink-0"
                tickRight={metronomeOn && isPlaying ? metronomeTickRight : true}
              />
            </button>
          </div>

          <div className="@container/player-tools flex items-center justify-end min-w-0 gap-0.5 sm:gap-1">
            {score && (
              <button
                ref={mixerButtonRef}
                type="button"
                onClick={() => setActivePopover((prev) => (prev === 'mixer' || prev === 'sound' ? null : 'mixer'))}
                className={`mr-auto sm:mr-1 min-w-9 hidden @min-[34rem]/transport:flex items-center justify-center gap-1.5 h-9 px-2 rounded-lg text-xs font-medium border border-white/15 ${
                  activePopover === 'mixer' || activePopover === 'sound'
                    ? 'bg-white/15 text-white'
                    : 'hover:bg-white/10'
                }`}
                title="Spuren und Mixer"
                aria-label={visibleTrackLabel ? `Spuren und Mixer: ${visibleTrackLabel}` : 'Spuren und Mixer'}
                aria-expanded={activePopover === 'mixer' || activePopover === 'sound'}
                aria-controls={activePopover === 'mixer' || activePopover === 'sound' ? 'tabslice-mixer' : undefined}
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0 text-blue-300" />
                <span className="hidden min-w-0 items-center gap-1.5 @min-[40rem]/transport:@min-[20rem]/player-tools:flex">
                  <span className="whitespace-nowrap text-blue-200">
                    Spuren &amp; Mixer{visibleTrackLabel && ':'}
                  </span>
                  {visibleTrackLabel && <span className="max-w-48 truncate">{visibleTrackLabel}</span>}
                  <ChevronDown className="w-3 h-3 shrink-0 text-zinc-400" />
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setActivePopover((prev) => (prev === 'view' ? null : 'view'))}
              className={`w-9 h-9 rounded-lg hidden @min-[34rem]/transport:flex items-center justify-center transition-colors shrink-0 ${
                activePopover === 'view'
                  ? 'bg-white/15 text-white'
                  : 'text-zinc-300 hover:text-white hover:bg-white/10'
              }`}
              title="Ansicht"
              aria-label="Ansicht"
              aria-expanded={activePopover === 'view'}
            >
              <Rows3 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              title={isFullscreen ? 'Vollbild verlassen' : 'Vollbild'}
              aria-label="Vollbild umschalten"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>

            <button
              ref={moreButtonRef}
              type="button"
              onClick={() => setActivePopover((prev) => (prev === 'menu' ? null : 'menu'))}
              className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors shrink-0 ${
                activePopover === 'menu'
                  ? 'bg-white/15 text-white'
                  : 'text-zinc-300 hover:text-white hover:bg-white/10'
              }`}
              title="Weitere Optionen, Einbetten & Teilen"
              aria-label="Weitere Optionen, Einbetten und Teilen"
              aria-expanded={activePopover === 'menu'}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Iframe embed dialog — opened from the context menu */}
      {shareDialogOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
          onClick={() => setShareDialogOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="tabslice-iframe-title"
            className="w-full max-w-lg bg-[#043240] border border-white/15 rounded-xl shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-white/10">
              <div className="min-w-0">
                <h2 id="tabslice-iframe-title" className="text-sm font-semibold text-zinc-100">
                  Player einbetten
                </h2>
                <p className="text-[11px] text-zinc-500">
                  Iframe-Code für Beitrag, Forum oder Website.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareDialogOpen(false)}
                className="p-1 text-zinc-400 hover:text-white rounded shrink-0"
                aria-label="Dialog schließen"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <textarea
                readOnly
                value={iframeSnippet}
                rows={5}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full resize-none rounded-lg bg-black/40 border border-white/10 text-zinc-200 font-mono text-[11px] leading-relaxed p-3 focus:outline-none focus:border-blue-500/60"
                aria-label="Iframe-Code"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] text-zinc-500">
                  Responsiv · 100 % Breite · {DEFAULT_EMBED_HEIGHT} px hoch
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleCopyIframe}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                      copiedHint === 'Iframe-Code kopiert'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[#c9361d] hover:bg-[#b52e18] text-white'
                    }`}
                  >
                    {copiedHint === 'Iframe-Code kopiert' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedHint === 'Iframe-Code kopiert' ? 'Kopiert' : 'Code kopieren'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShareDialogOpen(false)}
                    className="px-3 py-1.5 text-xs font-medium text-zinc-300 bg-white/8 hover:bg-white/15 rounded-lg transition-colors"
                  >
                    Schließen
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
