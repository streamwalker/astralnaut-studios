import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Pause, Play } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { track } from "@/lib/analytics";
import { supabase } from "@/integrations/supabase/client";
import { buildGlowFilter, HERO_GLOW_QUERY_KEY, type HeroGlow } from "@/lib/hero-glow";
import { DARKER_AGES_COVER, HERO_VIDEO_URL } from "@/lib/media";
import heroPoster from "@/assets/battlefield-atlantis-teaser-poster.jpg";
import baLogo from "@/assets/battlefield-atlantis-logo-clean.png";
import coaLogo from "@/assets/children-of-aquarius-logo-clean.png";
import daLogo from "@/assets/darker-ages-logo-clean.png";
import coaCover from "@/assets/coa-issue-1-cover.png";

type CTA = { label: string; to: string; params?: Record<string, string>; external?: boolean };

interface HeroSlot {
  id: string;
  tab: string;
  eyebrow: string;
  titleImage?: string;
  titleAlt?: string;
  titleText?: string;
  tagline: string;
  primary: CTA;
  secondary?: CTA;
  /** background art (image url) — ignored when video is set */
  backgroundImage?: string;
  /** background video url (used for slot 1) */
  backgroundVideo?: string;
  backgroundPoster?: string;
  /** override left-to-right legibility gradient */
  overlay?: string;
  /** optional accent for the active tab underline */
  accent?: string;
}

const HERO_SLOTS: HeroSlot[] = [
  {
    id: "battlefield-atlantis",
    tab: "Battlefield Atlantis",
    eyebrow: "Issue #1 is live · Read free",
    titleImage: baLogo,
    titleAlt: "Battlefield Atlantis",
    tagline:
      "The world before our world began. Meet the heroes of old who paved the way for our world today. The First Act is Free.",
    primary: {
      label: "Read the first act free",
      to: "https://realworldcomics.com/battlefield-atlantis/",
      external: true,
    },
    secondary: { label: "See the series", to: "/battlefield-atlantis" },
    // undefined when VITE_HERO_VIDEO_URL is unset — the poster still is used instead.
    backgroundVideo: HERO_VIDEO_URL,
    backgroundPoster: heroPoster,
    accent: "#22d3ff",
  },
  {
    id: "darker-ages",
    tab: "Darker Ages",
    eyebrow: "Coming soon · Add to your library",
    titleImage: daLogo,
    titleAlt: "Darker Ages",
    tagline:
      "A medieval reckoning told through firelight, blood, and prophecy. Witness the world before the gods left.",
    primary: { label: "Enter the series", to: "/darker-ages" },
    secondary: { label: "See pricing", to: "/pricing" },
    backgroundImage: DARKER_AGES_COVER,
    overlay:
      "linear-gradient(90deg, rgba(28,8,2,0.94) 0%, rgba(28,8,2,0.7) 40%, rgba(28,8,2,0.3) 80%, rgba(28,8,2,0.1) 100%)",
    accent: "#f97316",
  },
  {
    id: "children-of-aquarius",
    tab: "Children of Aquarius",
    eyebrow: "Cast · World · First look",
    titleImage: coaLogo,
    titleAlt: "Children of Aquarius",
    tagline:
      "Disclosure-era prophecy meets oceanic uprising. Meet the children before the world meets them.",
    primary: { label: "Meet the cast", to: "/children-of-aquarius" },
    secondary: { label: "See the slate", to: "/" },
    backgroundImage: coaCover,
    overlay:
      "linear-gradient(90deg, rgba(2,18,30,0.94) 0%, rgba(2,18,30,0.7) 40%, rgba(2,18,30,0.3) 80%, rgba(2,18,30,0.1) 100%)",
    accent: "#22d3ee",
  },
  {
    id: "ps5-milestone",
    tab: "PS5 Milestone",
    eyebrow: "Subscriber unlock · 1,000",
    titleText: "A PlayStation 5 unlocks at 1,000 subscribers.",
    tagline:
      "Patron tier unlocks cameo eligibility. Sweepstakes windows open every 10,000-subscriber milestone. No purchase necessary.",
    primary: { label: "See the milestone", to: "/pricing" },
    secondary: { label: "Browse the slate", to: "/" },
    overlay:
      "radial-gradient(120% 80% at 20% 30%, rgba(160,64,255,0.45), transparent 60%), radial-gradient(120% 80% at 100% 100%, rgba(34,211,255,0.35), transparent 55%), linear-gradient(180deg, #02000c, #06051a)",
    accent: "#f4c95d",
  },
];

const AUTOPLAY_MS = 15000;

/**
 * Stall guard for a slot whose video drives the advance.
 *
 * The normal path is the `ended` event. But `ended` never fires if the network
 * drops mid-stream or the tab is throttled hard enough to starve the decoder,
 * and a carousel that silently stops rotating is a worse failure than one that
 * moves on early. Comfortably longer than the teaser (40.5s) so it never
 * pre-empts a healthy playthrough.
 */
const VIDEO_STALL_MS = 70000;

export function HeroRotator({ enabled = true }: { enabled?: boolean } = {}) {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [saveData, setSaveData] = useState(false);
  const [videoUnplayable, setVideoUnplayable] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const advance = useCallback(() => {
    setActive((i) => (i + 1) % HERO_SLOTS.length);
  }, []);

  // Both are read inside SlotPanel's play effect, so they must be referentially
  // stable — an inline arrow here would re-run that effect on every render and
  // restart playback each time.
  const markVideoUnplayable = useCallback(() => setVideoUnplayable(true), []);

  const { data: glowRows } = useQuery({
    queryKey: HERO_GLOW_QUERY_KEY,
    staleTime: 60_000,
    queryFn: async (): Promise<HeroGlow[]> => {
      const { data, error } = await supabase
        .from("hero_logo_glow")
        .select("series_slug, enabled, color, intensity, spread");
      if (error) throw error;
      return (data ?? []) as HeroGlow[];
    },
  });
  const glowMap = new Map<string, HeroGlow>();
  (glowRows ?? []).forEach((g) => glowMap.set(g.series_slug, g));

  // Detect reduced motion (disables autoplay + video).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  // Respect Save-Data and metered/slow connections. The loop is ~5 MiB, which is
  // rude to pull onto a capped plan for decoration the reader did not ask for —
  // and the poster still is a finished piece of art, not a degraded placeholder.
  // `connection` is not in every browser's lib.dom, hence the narrow cast.
  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const conn = (
      navigator as Navigator & {
        connection?: {
          saveData?: boolean;
          effectiveType?: string;
          addEventListener?: (t: string, l: () => void) => void;
          removeEventListener?: (t: string, l: () => void) => void;
        };
      }
    ).connection;
    if (!conn) return;
    const update = () =>
      setSaveData(conn.saveData === true || /^(slow-2g|2g|3g)$/.test(conn.effectiveType ?? ""));
    update();
    conn.addEventListener?.("change", update);
    return () => conn.removeEventListener?.("change", update);
  }, []);

  // Pause on tab-hidden.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // A slot with a playable background video holds the stage until the video
  // finishes, rather than being cut off a third of the way in by the flat
  // AUTOPLAY_MS timer. `videoUnplayable` covers autoplay refusal and decode
  // errors, where no `ended` event is ever coming and the timer must take over.
  const activeSlot = HERO_SLOTS[active];
  const videoDrivesAdvance =
    !reducedMotion && !saveData && !videoUnplayable && !!activeSlot?.backgroundVideo;

  // A fresh slot deserves a fresh verdict — a video that failed on a dead
  // connection should be retried once the carousel comes back around.
  useEffect(() => {
    setVideoUnplayable(false);
  }, [active]);

  // Autoplay.
  useEffect(() => {
    if (!enabled || paused || userPaused || reducedMotion) return;
    // When the video owns the pacing this timeout is only a stall guard — a
    // healthy playthrough fires `ended` well before VIDEO_STALL_MS elapses.
    const t = window.setTimeout(advance, videoDrivesAdvance ? VIDEO_STALL_MS : AUTOPLAY_MS);
    return () => window.clearTimeout(t);
  }, [active, paused, userPaused, reducedMotion, videoDrivesAdvance, advance, enabled]);

  // Fire view event per slot.
  useEffect(() => {
    if (enabled) track("hero_slot_view", { slot: HERO_SLOTS[active]?.id });
  }, [active, enabled]);

  // Keyboard nav.
  const onKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setActive((i) => (i + 1) % HERO_SLOTS.length);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setActive((i) => (i - 1 + HERO_SLOTS.length) % HERO_SLOTS.length);
    }
  }, []);

  // Touch swipe.
  const touchX = useRef<number | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    touchX.current = e.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchX.current == null) return;
    const dx = (e.changedTouches[0]?.clientX ?? 0) - touchX.current;
    if (Math.abs(dx) > 50) {
      setActive((i) => (i + (dx < 0 ? 1 : -1) + HERO_SLOTS.length) % HERO_SLOTS.length);
    }
    touchX.current = null;
  };

  const nextIdx = (active + 1) % HERO_SLOTS.length;

  return (
    <section
      ref={rootRef}
      aria-roledescription="carousel"
      aria-label="Featured properties"
      className="relative w-full overflow-hidden min-h-[480px] sm:min-h-[560px] md:min-h-[640px]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onKeyDown={onKey}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      tabIndex={0}
    >
      {HERO_SLOTS.map((slot, i) => (
        <SlotPanel
          key={slot.id}
          slot={slot}
          isActive={i === active}
          shouldRender={i === active || i === nextIdx}
          allowVideo={enabled && !reducedMotion && !saveData}
          paused={paused || userPaused}
          onEnded={advance}
          onUnplayable={markVideoUnplayable}
        />
      ))}

      {!reducedMotion && (
        <button
          type="button"
          onClick={() => setUserPaused((value) => !value)}
          aria-label={userPaused ? "Resume featured stories" : "Pause featured stories"}
          aria-pressed={userPaused}
          className="absolute right-4 top-4 z-30 flex min-h-11 items-center gap-2 rounded-full border border-white/25 bg-black/65 px-4 text-xs font-semibold text-white backdrop-blur hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-white"
        >
          {userPaused ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />}
          {userPaused ? "Resume" : "Pause"}
        </button>
      )}

      {/* Content rendered over the active background. */}
      <div className="container-wide pointer-events-none relative z-20 flex min-h-[480px] items-center pb-16 pt-20 sm:min-h-[560px] sm:pb-20 sm:pt-10 md:min-h-[640px] md:pb-24 md:pt-16">
        <div className="pointer-events-auto max-w-2xl">
          <SlotContent slot={HERO_SLOTS[active]!} glow={glowMap.get(HERO_SLOTS[active]!.id)} />
        </div>
      </div>

      {/* Marvel-style tab strip. */}
      <div
        role="tablist"
        aria-label="Featured property tabs"
        className="absolute inset-x-0 bottom-0 z-30 border-t border-white/10 backdrop-blur-md"
        style={{ background: "linear-gradient(180deg, rgba(0,0,0,0.0), rgba(0,0,0,0.75))" }}
      >
        <div className="container-wide flex gap-1 overflow-x-auto py-1.5 sm:gap-2 sm:py-3">
          {HERO_SLOTS.map((slot, i) => {
            const isActive = i === active;
            return (
              <button
                key={slot.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={`hero-slot-${slot.id}`}
                onClick={() => setActive(i)}
                className="group relative shrink-0 px-2 py-1.5 text-left transition-colors sm:px-4 sm:py-2"
              >
                <div
                  className={`text-[9px] font-black uppercase tracking-[2px] transition-colors sm:text-[10px] sm:tracking-[2.5px] ${
                    isActive ? "text-white" : "text-white/55 group-hover:text-white/90"
                  }`}
                >
                  {slot.tab}
                </div>
                <div
                  aria-hidden
                  className="absolute inset-x-2 top-0 h-[3px] origin-left transition-transform duration-300 sm:inset-x-3"
                  style={{
                    background: slot.accent ?? "#ed1d24",
                    transform: isActive ? "scaleX(1)" : "scaleX(0)",
                  }}
                />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function SlotPanel({
  slot,
  isActive,
  shouldRender,
  allowVideo,
  paused,
  onEnded,
  onUnplayable,
}: {
  slot: HeroSlot;
  isActive: boolean;
  shouldRender: boolean;
  allowVideo: boolean;
  paused: boolean;
  onEnded: () => void;
  onUnplayable: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Only render the video element for the active slot to avoid pulling N videos in parallel.
  const renderVideo = isActive && allowVideo && !!slot.backgroundVideo;

  // Hovering the hero pauses rotation; the video has to honour that too, or the
  // slot would advance out from under a reader who paused it deliberately.
  useEffect(() => {
    if (!renderVideo) return;
    const v = videoRef.current;
    if (!v) return;
    if (paused) {
      v.pause();
      return;
    }
    const p = v.play();
    if (p && typeof p.then === "function") {
      p.then(() => track("hero_video_played", { slot: slot.id })).catch(() => {
        // Autoplay refused. No `ended` event is coming, so hand pacing back to
        // the timer rather than letting the carousel sit on a frozen poster.
        track("hero_video_blocked", { slot: slot.id });
        onUnplayable();
      });
    }
  }, [renderVideo, paused, slot.id, onUnplayable]);

  return (
    <div
      aria-hidden={!isActive}
      className={`absolute inset-0 transition-opacity duration-700 ${isActive ? "opacity-100" : "opacity-0"}`}
      style={{ pointerEvents: isActive ? "auto" : "none" }}
    >
      {/* Only paint the still for the active slot + the next one. Off-screen slots stay unloaded. */}
      {shouldRender && (slot.backgroundImage || slot.backgroundPoster) && (
        <img
          className="absolute inset-0 h-full w-full object-cover"
          src={slot.backgroundImage ?? slot.backgroundPoster}
          alt=""
          loading={isActive ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={isActive ? "high" : "low"}
          aria-hidden
        />
      )}
      {renderVideo && (
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full object-cover"
          src={slot.backgroundVideo}
          poster={slot.backgroundPoster}
          autoPlay
          muted
          playsInline
          // Deliberately NOT looped. This slot holds the stage for one full
          // playthrough and `ended` is what moves the carousel on, so a loop
          // would mean `ended` never fires and rotation stops dead.
          onEnded={onEnded}
          // Decode/network failure: same reasoning as a refused play() — no
          // `ended` is coming, so give the pacing back to the timer.
          onError={onUnplayable}
          // metadata-only avoids pulling the full teaser on first paint; play() will stream on demand
          preload="metadata"
          tabIndex={-1}
          aria-hidden
        />
      )}

      {/* Legibility overlay (left-darkening). */}
      <div
        className="absolute inset-0"
        style={{
          background:
            slot.overlay ??
            "linear-gradient(90deg, rgba(5,8,14,0.92) 0%, rgba(5,8,14,0.7) 40%, rgba(5,8,14,0.35) 75%, rgba(5,8,14,0.15) 100%)",
        }}
      />
      {/* Bottom fade into page background. */}
      <div
        className="absolute inset-x-0 bottom-0 h-40"
        style={{ background: "linear-gradient(180deg, transparent, var(--bg, #02000c))" }}
      />
    </div>
  );
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia("(max-width: 640px)");
    const update = () => setIsMobile(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);
  return isMobile;
}

function SlotContent({ slot, glow }: { slot: HeroSlot; glow?: HeroGlow }) {
  const [imgFailed, setImgFailed] = useState(false);
  const isMobile = useIsMobile();

  // Reset failure flag if the slot's logo changes.
  useEffect(() => {
    setImgFailed(false);
  }, [slot.titleImage]);

  const showImage = !!slot.titleImage && !imgFailed;
  const fallbackTitle = slot.titleText ?? slot.titleAlt ?? "";

  const effectiveGlow: HeroGlow | undefined = isMobile
    ? {
        series_slug: glow?.series_slug ?? slot.id,
        color: glow?.color ?? "#ffffff",
        enabled: true,
        intensity: Math.min(100, Math.round((glow?.intensity ?? 40) * 1.6 + 10)),
        spread: Math.min(200, Math.round((glow?.spread ?? 40) * 1.35 + 6)),
      }
    : glow;

  return (
    <div id={`hero-slot-${slot.id}`} key={slot.id} className="animate-fade-in relative z-20">
      <div
        className="pointer-events-none select-none text-[11px] font-black uppercase tracking-[4px]"
        style={{ color: slot.accent ?? "var(--neon)" }}
      >
        {slot.eyebrow}
      </div>

      {showImage ? (
        <h1 className="mt-5">
          <span className="sr-only">{slot.titleAlt ?? fallbackTitle}</span>
          <img
            src={slot.titleImage}
            alt=""
            aria-hidden="true"
            className="pointer-events-none select-none h-auto w-full max-w-[440px]"
            style={{ filter: buildGlowFilter(effectiveGlow) }}
            loading="eager"
            fetchPriority="high"
            draggable={false}
            onError={() => setImgFailed(true)}
          />
        </h1>
      ) : (
        <h1 className="pointer-events-none select-none mt-5 text-fluid-h1 font-black tracking-tight text-white drop-shadow-[0_4px_18px_rgba(0,0,0,0.7)]">
          {fallbackTitle}
        </h1>
      )}

      <p className="pointer-events-none select-none mt-5 max-w-xl text-base text-white/85 md:text-lg">
        {slot.tagline}
      </p>

      <div className="pointer-events-auto relative z-20 mt-7 flex flex-wrap gap-3">
        <CtaButton cta={slot.primary} slot={slot.id} variant="marvel" />
        {slot.secondary && <CtaButton cta={slot.secondary} slot={slot.id} variant="ghost" />}
      </div>
    </div>
  );
}

function CtaButton({
  cta,
  slot,
  variant,
}: {
  cta: CTA;
  slot: string;
  variant: "marvel" | "ghost";
}) {
  const className = variant === "marvel" ? "btn-marvel" : "btn-hero-ghost";
  const onClick = () => track("hero_cta_click", { slot, target: cta.to });
  const children: ReactNode = (
    <>
      {cta.label}
      <span aria-hidden className="ml-2">
        →
      </span>
    </>
  );
  if (cta.external) {
    return (
      <a href={cta.to} className={className} onClick={onClick}>
        {children}
      </a>
    );
  }
  if (cta.params) {
    return (
      <Link
        to={cta.to as "/reader/$series/$issue"}
        params={cta.params as { series: string; issue: string }}
        className={className}
        onClick={onClick}
      >
        {children}
      </Link>
    );
  }
  return (
    <Link to={cta.to} className={className} onClick={onClick}>
      {children}
    </Link>
  );
}
