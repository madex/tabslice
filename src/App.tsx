import {Code2, LogIn, LogOut, Plus} from 'lucide-react';
import {useCallback, useEffect, useMemo, useState} from 'react';
import {AdminLoginModal} from './components/AdminLoginModal';
import {CreateSliceModal} from './components/CreateSliceModal';
import {EmbedModal} from './components/EmbedModal';
import {HostingGuide} from './components/HostingGuide';
import {SliceLibrary} from './components/SliceLibrary';
import {TabSlicePlayer} from './components/TabSlicePlayer';
import {DEMO_SCORES} from './data/demoScores';
import {
  CountInModeParam,
  DEFAULT_EMBED_HEIGHT,
  SliceRecord,
  SoundFontPresetId,
  StaveModeParam,
  fetchAdminSession,
  fetchSliceById,
  fetchSlices,
  logoutAdmin,
} from './types/slice';

interface RouteConfig {
  embed: boolean;
  admin: boolean;
  routeSliceId: string | null;
  fileUrl: string | null;
  demo: string;
  showHeader: boolean;
  layout?: SliceRecord['defaultLayout'];
  defaultLayout: SliceRecord['defaultLayout'];
  stave?: StaveModeParam;
  tracks: number[];
  fretboard: boolean;
  metronome: boolean;
  countIn: CountInModeParam;
  loop: boolean;
  speed: number;
  soundFont?: SoundFontPresetId;
  dark?: boolean;
}

function parseRouteConfig(): RouteConfig {
  const pathname = window.location.pathname;
  const params = new URLSearchParams(window.location.search);

  const embedMatch = pathname.match(/^\/slices\/([^/]+)\/embed\/?$/);
  const sliceMatch = pathname.match(/^\/slices\/([^/]+)\/?$/);

  const routeSliceId = embedMatch
    ? decodeURIComponent(embedMatch[1])
    : sliceMatch
      ? decodeURIComponent(sliceMatch[1])
      : null;

  const embed = Boolean(embedMatch) || params.get('embed') === '1' || params.get('embed') === 'true';
  const admin = pathname.replace(/\/+$/, '') === '/admin';
  const fileUrl = params.get('file');
  const demoParam = params.get('demo');
  const demo = DEMO_SCORES.some((d) => d.id === demoParam) ? demoParam! : 'ensemble';

  const headerParam = params.get('header') ?? params.get('title');
  const showHeader = headerParam !== '0' && headerParam !== 'false';

  const layoutParam = params.get('layout');
  // A phone cannot show a page-wide score legibly; fall back to the
  // single-strip (horizontal) layout below 640px unless the URL says otherwise.
  const narrowViewport =
    typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth < 640;
  const layout = layoutParam === 'horizontal' || layoutParam === 'page' ? layoutParam : undefined;
  const defaultLayout = narrowViewport ? 'horizontal' : 'page';

  const staveParam = params.get('stave');
  const stave: StaveModeParam | undefined =
    staveParam === 'default' || staveParam === 'scoretab' || staveParam === 'tab' || staveParam === 'score'
      ? staveParam
      : undefined;

  const tracks = (params.get('track') ?? '')
    .split(',')
    .filter((track) => /^[1-9]\d*$/.test(track))
    .map(Number)
    .filter(Number.isSafeInteger);

  const fretboard = params.get('fretboard') === '1' || params.get('fretboard') === 'true';
  const metronome = params.get('metronome') === '1' || params.get('metronome') === 'true';
  const loop = params.get('loop') === '1' || params.get('loop') === 'true';
  const darkParam = params.get('dark');
  const dark = darkParam === '1' || darkParam === 'true'
    ? true
    : darkParam === '0' || darkParam === 'false' ? false : undefined;

  const countInParam = params.get('countin');
  const countIn: CountInModeParam =
    countInParam === 'off' || countInParam === 'first' || countInParam === 'always'
      ? countInParam
      : 'first';

  const speedParam = Number(params.get('speed'));
  const speed =
    Number.isFinite(speedParam) && speedParam >= 25 && speedParam <= 200 ? speedParam / 100 : 1;

  const sfParam = params.get('sf');
  const soundFont: SoundFontPresetId | undefined =
    sfParam === 'generaluser' ||
    sfParam === 'fluidr3' ||
    sfParam === 'musescore' ||
    sfParam === 'sonivox'
      ? sfParam
      : undefined;

  return {
    embed,
    admin,
    routeSliceId,
    fileUrl,
    demo,
    showHeader,
    layout,
    defaultLayout,
    stave,
    tracks,
    fretboard,
    metronome,
    countIn,
    loop,
    speed,
    soundFont,
    dark,
  };
}

export default function App() {
  const routeConfig = useMemo(() => parseRouteConfig(), []);

  const [slices, setSlices] = useState<SliceRecord[]>([]);
  const [isLoadingSlices, setIsLoadingSlices] = useState<boolean>(true);
  const [activeSlice, setActiveSlice] = useState<SliceRecord | null>(null);
  const [playerStartTracks, setPlayerStartTracks] = useState(routeConfig.tracks);
  const [sliceNotFound, setSliceNotFound] = useState<boolean>(false);

  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [adminChecked, setAdminChecked] = useState<boolean>(false);
  const [adminModalOpen, setAdminModalOpen] = useState<boolean>(false);

  const [activeView, setActiveView] = useState<'player' | 'library' | 'hosting'>('player');
  const [embedPreviewMode, setEmbedPreviewMode] = useState<boolean>(false);
  const [embedModalOpen, setEmbedModalOpen] = useState<boolean>(false);
  const [embedTargetSlice, setEmbedTargetSlice] = useState<SliceRecord | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState<boolean>(false);
  const [pendingPublishFile, setPendingPublishFile] = useState<File | null>(null);

  const refreshSlices = useCallback(async () => {
    setIsLoadingSlices(true);
    try {
      const list = await fetchSlices();
      setSlices(list);
      return list;
    } catch {
      return [];
    } finally {
      setIsLoadingSlices(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchAdminSession().then((authenticated) => {
      if (cancelled) return;
      setIsAdmin(authenticated);
      setAdminChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      // A public slice link is resolved directly by its UUID. No library call
      // and no authentication are needed.
      if (routeConfig.routeSliceId) {
        try {
          const found = await fetchSliceById(routeConfig.routeSliceId);
          if (!cancelled) {
            if (found) {
              setActiveSlice(found);
              setSliceNotFound(false);
            } else {
              setSliceNotFound(true);
            }
          }
        } catch {
          if (!cancelled) setSliceNotFound(true);
        } finally {
          if (!cancelled) setIsLoadingSlices(false);
        }
        return;
      }

      if (routeConfig.embed) {
        setIsLoadingSlices(false);
        return;
      }

      if (!adminChecked || !isAdmin) {
        setIsLoadingSlices(false);
        return;
      }

      const list = await refreshSlices();
      if (cancelled) return;

      if (!routeConfig.fileUrl && list.length > 0) {
        // Default to the bass demo if present, otherwise the newest slice.
        const bass = list.find((s) => s.title.toLowerCase().includes('fingerstyle bass'));
        setActiveSlice(bass || list[0]);
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, [routeConfig, refreshSlices, adminChecked, isAdmin]);

  useEffect(() => {
    if (!adminChecked) return;
    if (routeConfig.admin && !isAdmin) {
      setAdminModalOpen(true);
    }
    if (routeConfig.admin && isAdmin) {
      setActiveView('library');
      void refreshSlices();
    }
  }, [routeConfig.admin, adminChecked, isAdmin, refreshSlices]);

  const handleAdminSuccess = useCallback(() => {
    setAdminModalOpen(false);
    setIsAdmin(true);
    setActiveView('library');
    void refreshSlices();
    if (routeConfig.admin) {
      window.history.replaceState(null, '', '/');
    }
  }, [refreshSlices, routeConfig.admin]);

  const handleLogout = useCallback(async () => {
    await logoutAdmin();
    setIsAdmin(false);
    setSlices([]);
    setAdminModalOpen(false);
    setActiveView('player');
  }, []);

  const handleSelectSlice = useCallback((slice: SliceRecord) => {
    // “Öffnen” always starts from the file, even after visiting a URL with ?track=.
    setPlayerStartTracks([]);
    setActiveSlice(slice);
    setSliceNotFound(false);
    setActiveView('player');
    if (window.location.pathname !== `/slices/${slice.id}`) {
      window.history.replaceState(null, '', `/slices/${slice.id}`);
    } else if (window.location.search) {
      const url = new URL(window.location.href);
      url.searchParams.delete('track');
      window.history.replaceState(null, '', url);
    }
  }, []);

  const handleSliceCreated = useCallback((slice: SliceRecord) => {
    setSlices((prev) => [slice, ...prev.filter((s) => s.id !== slice.id)]);
  }, []);

  const handleSliceDeleted = useCallback(
    (deletedId: string) => {
      setSlices((prev) => {
        const next = prev.filter((s) => s.id !== deletedId);
        if (activeSlice?.id === deletedId) {
          setActiveSlice(next[0] ?? null);
          window.history.replaceState(null, '', '/');
        }
        return next;
      });
    },
    [activeSlice],
  );

  // Pure frameless iframe embed mode (/slices/:id/embed/ or ?embed=1)
  if (routeConfig.embed) {
    if (routeConfig.routeSliceId && isLoadingSlices && !activeSlice) {
      return (
        <main className="tabslice-embed-page w-screen h-screen flex items-center justify-center text-xs [color:light-dark(#52525b,#d4d4d8)]">
          <div className="flex flex-col items-center gap-2.5">
            <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <span>Slice wird geladen…</span>
          </div>
        </main>
      );
    }

    if (sliceNotFound) {
      return (
        <main className="tabslice-embed-page w-screen h-screen flex items-center justify-center p-6 text-center [color:light-dark(#52525b,#d4d4d8)]">
          <div className="space-y-1.5 max-w-md">
            <p className="text-sm font-semibold">Slice nicht gefunden</p>
            <p className="text-xs">
              Die angeforderte Partitur existiert auf diesem Server nicht.
            </p>
          </div>
        </main>
      );
    }

    const qs = new URLSearchParams(window.location.search);
    const embedFretboard = qs.has('fretboard')
      ? routeConfig.fretboard
      : activeSlice?.showFretboard || routeConfig.fretboard;

    return (
      <main className="tabslice-embed-page w-screen h-[100dvh] overflow-hidden p-2">
        <TabSlicePlayer
          isEmbedMode
          activeSlice={activeSlice}
          initialFileUrl={routeConfig.fileUrl}
          demoId={routeConfig.demo}
          initialShowHeader={routeConfig.showHeader}
          initialLayout={routeConfig.layout}
          defaultLayout={activeSlice?.defaultLayout ?? routeConfig.defaultLayout}
          initialStaveProfile={routeConfig.stave}
          initialTracks={routeConfig.tracks}
          initialFretboard={embedFretboard}
          initialMetronome={routeConfig.metronome}
          initialCountIn={routeConfig.countIn}
          initialLoop={routeConfig.loop}
          initialSpeed={routeConfig.speed}
          initialSoundFont={routeConfig.soundFont}
          initialDark={routeConfig.dark}
        />
      </main>
    );
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-[#F4F5F7] text-zinc-900 overflow-hidden">
      {/* Strict 3-Zone Top Bar: [Brand wordmark] — [4 concise nav links] — [1 Primary CTA] */}
      <header className="h-14 px-6 bg-white border-b border-zinc-200 flex items-center justify-between gap-8 shrink-0">
        <a
          href="/"
          className="text-base font-bold tracking-tight text-zinc-950 whitespace-nowrap shrink-0"
        >
          TabSlice
        </a>

        <nav className="flex items-center gap-4 sm:gap-6 text-xs sm:text-sm font-medium text-zinc-600">
          <button
            type="button"
            onClick={() => setActiveView('player')}
            className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer pb-0.5 border-b-2 ${
              activeView === 'player'
                ? 'text-zinc-950 border-blue-600'
                : 'border-transparent hover:text-zinc-950'
            }`}
          >
            Player
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setActiveView('library');
                void refreshSlices();
              }}
              className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer pb-0.5 border-b-2 ${
                activeView === 'library'
                  ? 'text-zinc-950 border-blue-600'
                  : 'border-transparent hover:text-zinc-950'
              }`}
            >
              Bibliothek ({slices.length})
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveView('hosting')}
              className={`hidden md:inline-block transition-colors whitespace-nowrap shrink-0 cursor-pointer pb-0.5 border-b-2 ${
                activeView === 'hosting'
                  ? 'text-zinc-950 border-blue-600'
                  : 'border-transparent hover:text-zinc-950'
              }`}
            >
              Hosting &amp; Konfiguration
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setEmbedTargetSlice(activeSlice);
              setEmbedModalOpen(true);
            }}
            className="hidden sm:inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer pb-0.5 border-b-2 border-transparent hover:text-zinc-950"
          >
            <Code2 className="w-3.5 h-3.5" />
            Forum-Code
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {isAdmin ? (
            <>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-zinc-600 hover:text-zinc-900 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                title="Admin-Sitzung beenden"
              >
                <LogOut className="w-3.5 h-3.5" />
                Abmelden
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingPublishFile(null);
                  setCreateModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Slice erstellen
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setAdminModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-zinc-600 bg-white border border-zinc-200 hover:bg-zinc-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              Admin
            </button>
          )}
        </div>
      </header>

      {/* Main Content Stage */}
      {activeView === 'library' && isAdmin ? (
        <SliceLibrary
          slices={slices}
          activeSliceId={activeSlice?.id ?? null}
          isLoading={isLoadingSlices}
          onRefresh={refreshSlices}
          onSelectSlice={handleSelectSlice}
          onEmbedSlice={(slice) => {
            setEmbedTargetSlice(slice);
            setEmbedModalOpen(true);
          }}
          onOpenCreateModal={() => {
            setPendingPublishFile(null);
            setCreateModalOpen(true);
          }}
          onSliceUploaded={handleSliceCreated}
          onSliceDeleted={handleSliceDeleted}
        />
      ) : activeView === 'hosting' && isAdmin ? (
        <HostingGuide />
      ) : (
        <main
          className={`flex-1 min-h-0 flex flex-col ${
            embedPreviewMode ? 'items-center justify-start overflow-y-auto p-6 sm:p-10' : ''
          }`}
        >
          {embedPreviewMode && (
            <div className="w-full max-w-[750px] mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-zinc-600 flex flex-wrap items-center gap-2">
                <span className="font-semibold text-zinc-900">
                  Andy&apos;s Basscamp — Iframe-Vorschau
                </span>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setEmbedTargetSlice(activeSlice);
                    setEmbedModalOpen(true);
                  }}
                  className="font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
                >
                  Forum-Code kopieren
                </button>
                <button
                  type="button"
                  onClick={() => setEmbedPreviewMode(false)}
                  className="font-medium text-zinc-600 hover:text-zinc-900 whitespace-nowrap"
                >
                  Vollansicht
                </button>
              </div>
            </div>
          )}

          <div
            className={
              embedPreviewMode
                ? 'w-full max-w-[750px] shrink-0 p-2'
                : 'flex-1 min-h-0 w-full'
            }
            style={embedPreviewMode ? {height: DEFAULT_EMBED_HEIGHT} : undefined}
          >
            <TabSlicePlayer
              isEmbedMode={false}
              activeSlice={activeSlice}
              initialFileUrl={routeConfig.fileUrl}
              demoId={routeConfig.demo}
              onPublishLocalFile={
                isAdmin
                  ? (file) => {
                      setPendingPublishFile(file);
                      setCreateModalOpen(true);
                    }
                  : undefined
              }
              initialShowHeader={routeConfig.showHeader}
              initialLayout={routeConfig.layout}
              defaultLayout={routeConfig.defaultLayout}
              initialStaveProfile={routeConfig.stave}
              initialTracks={playerStartTracks}
              initialFretboard={routeConfig.fretboard}
              initialMetronome={routeConfig.metronome}
              initialCountIn={routeConfig.countIn}
              initialLoop={routeConfig.loop}
              initialSpeed={routeConfig.speed}
              initialSoundFont={routeConfig.soundFont}
              initialDark={routeConfig.dark}
              embedPreviewMode={embedPreviewMode}
              onToggleEmbedPreview={() => setEmbedPreviewMode((prev) => !prev)}
            />
          </div>
        </main>
      )}

      <CreateSliceModal
        isOpen={createModalOpen && isAdmin}
        onClose={() => {
          setCreateModalOpen(false);
          setPendingPublishFile(null);
        }}
        initialFile={pendingPublishFile}
        onSliceCreated={handleSliceCreated}
        onOpenSliceInPlayer={handleSelectSlice}
      />

      <EmbedModal
        isOpen={embedModalOpen}
        onClose={() => setEmbedModalOpen(false)}
        slices={slices}
        activeSlice={embedTargetSlice || activeSlice}
      />

      <AdminLoginModal
        isOpen={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        onSuccess={handleAdminSuccess}
      />
    </div>
  );
}
