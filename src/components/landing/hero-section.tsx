"use client";

import { useState, useEffect, useCallback, useSyncExternalStore } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Lock,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  CheckCircle2,
} from "lucide-react";

interface HeroSlide {
  id: string;
  name: string;
  title: string;
  category: string;
  badge: string;
  url: string;
  image: string;
  video?: string;
  alt: string;
  accent: "emerald" | "blue" | "cyan" | "purple" | "amber";
  tagline: string;
  highlights: string[];
}

const HERO_SLIDES: HeroSlide[] = [
  {
    id: "borehole-3d",
    name: "3D Borehole View",
    title: "Interactive 3D Borehole & Petrel Log Ribbons",
    category: "3D Subsurface Engine",
    badge: "Live WebGL 3D • Caliper Mesh",
    url: "wellqcplus.internal/wells/tuja-2/3d-borehole",
    image: "/brand/hero-3d-borehole.jpg",
    video: "/brand/hero-3d-borehole.mp4",
    alt: "WellQCPlus Interactive 3D Borehole Cylinder and Caliper Washout Mesh with Petrel Log Ribbons",
    accent: "cyan",
    tagline:
      "360° rotatable WebGL borehole cylinder with lithology color mapping, caliper washout mesh, radial GR/RT fins, and depth horizon slicing",
    highlights: [
      "360° WebGL Borehole Cylinder",
      "Radial GR & RT Log Ribbons",
      "Caliper Washout 3D Mesh",
    ],
  },
  {
    id: "wireline-viewer",
    name: "Wireline Log Viewer",
    title: "Calibrated Multi-Track Wireline Viewer",
    category: "Primary Workstation",
    badge: "TUJA 2 • Scale 1:500 Wireline",
    url: "wellqcplus.internal/wells/tuja-2/viewer",
    image: "/brand/hero-wireline-viewer.png",
    alt: "WellQCPlus Calibrated Multi-Track Wireline Log Workstation showing TUJA 2 Borehole Log with GR, RT, and CALI tracks",
    accent: "emerald",
    tagline:
      "Interactive multi-track wireline display with calibrated API scales, logarithmic resistivity decades, and live depth cursor",
    highlights: [
      "Calibrated Tracks (GR, RT, CALI)",
      "Live Depth Cursor & Telemetry Tooltip",
      "Depth Range 1989.7m – 3711.2m",
    ],
  },
  {
    id: "subsurface-analytics",
    name: "Subsurface Analytics",
    title: "Petrophysical Analytics & Quality Benchmarks",
    category: "Subsurface Intelligence",
    badge: "Basin & Fleet Analytics",
    url: "wellqcplus.internal/analytics",
    image: "/brand/hero-analytics.jpg",
    alt: "WellQCPlus Petrophysical Analytics and Subsurface Quality Benchmarks displaying fleet scores, operator benchmarks, and anomaly aggregation",
    accent: "purple",
    tagline:
      "Live subsurface intelligence aggregating fleet quality scores, operator benchmarks, and critical anomalies across all basins",
    highlights: [
      "Operator Quality Benchmarking",
      "Fleet Anomaly Aggregation",
      "Regional Basin Intelligence",
    ],
  },
];

const ACCENT_STYLES = {
  emerald: {
    pill: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
    glow: "from-emerald-500/20 to-teal-500/20",
    indicator: "bg-emerald-500",
    border: "border-emerald-500/40",
  },
  blue: {
    pill: "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30",
    glow: "from-blue-500/20 to-indigo-500/20",
    indicator: "bg-blue-500",
    border: "border-blue-500/40",
  },
  cyan: {
    pill: "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/30",
    glow: "from-cyan-500/20 to-teal-500/20",
    indicator: "bg-cyan-500",
    border: "border-cyan-500/40",
  },
  purple: {
    pill: "bg-purple-500/15 text-purple-600 dark:text-purple-400 border-purple-500/30",
    glow: "from-purple-500/20 to-pink-500/20",
    indicator: "bg-purple-500",
    border: "border-purple-500/40",
  },
  amber: {
    pill: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
    glow: "from-amber-500/20 to-orange-500/20",
    indicator: "bg-amber-500",
    border: "border-amber-500/40",
  },
};

const emptySubscribe = () => () => {};
const getServerFalse = () => false;

function shouldLoadHeroVideo(): boolean {
  if (typeof window === "undefined") return false;
  // Never eagerly download 4.4MB MP4 on narrow mobile screens, reduced-motion, or Save-Data mode
  if (window.innerWidth < 768) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return false;
  return true;
}

export function HeroSection() {
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const enableDesktopVideo = useSyncExternalStore(
    emptySubscribe,
    shouldLoadHeroVideo,
    getServerFalse
  );

  const currentSlide = HERO_SLIDES[currentSlideIndex];
  const accent = ACCENT_STYLES[currentSlide.accent];
  const slideDurationMs = currentSlide.video && enableDesktopVideo ? 12000 : 5000;

  const handleNext = useCallback(() => {
    setCurrentSlideIndex((prev) => (prev + 1) % HERO_SLIDES.length);
  }, []);

  const handlePrev = useCallback(() => {
    setCurrentSlideIndex((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length);
  }, []);

  const goToSlide = (idx: number) => {
    setCurrentSlideIndex(idx);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    setTouchStartX(e.touches[0].clientX);
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX === null) return;
    const touchEndX = e.changedTouches[0].clientX;
    const diff = touchStartX - touchEndX;
    if (diff > 40) {
      handleNext();
    } else if (diff < -40) {
      handlePrev();
    }
    setTouchStartX(null);
  };

  // Single timer per slide — zero 50ms interval React re-renders
  useEffect(() => {
    if (isPaused) return;
    const timer = window.setTimeout(handleNext, slideDurationMs);
    return () => window.clearTimeout(timer);
  }, [isPaused, currentSlideIndex, handleNext, slideDurationMs]);

  return (
    <section
      id="home"
      className="relative pt-28 pb-16 md:pt-44 md:pb-32 overflow-hidden border-b border-slate-200/70 dark:border-slate-800/60"
    >
      {/* Background Dynamic Ambient Glows */}
      <div
        className={`absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[700px] h-[700px] bg-gradient-to-tr ${accent.glow} rounded-full blur-[140px] pointer-events-none transition-opacity duration-700`}
        aria-hidden="true"
      />
      <div
        className="absolute top-1/3 left-10 w-[300px] h-[300px] bg-emerald-500/5 dark:bg-emerald-500/10 rounded-full blur-[100px] pointer-events-none"
        aria-hidden="true"
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        {/* Immediately visible SSR hero copy for fast FCP/LCP */}
        <div className="text-center max-w-4xl mx-auto space-y-5 sm:space-y-6">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs font-semibold tracking-wide uppercase shadow-inner">
            <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Next-Gen Petrophysical Quality Assurance</span>
          </div>

          <h1 className="hero-heading text-3xl sm:text-6xl lg:text-7xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.18] sm:leading-[1.15]">
            Automated Well Log <br />
            <span className="bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 dark:from-emerald-400 dark:via-teal-300 dark:to-cyan-400 bg-clip-text text-transparent">
              Quality Assurance &amp; Standardisation
            </span>
          </h1>

          <p className="text-base sm:text-xl text-slate-600 dark:text-slate-300 font-normal leading-relaxed max-w-3xl mx-auto px-2 sm:px-0">
            Autonomous subsurface data assurance for oil &amp; gas operators. Validate LAS 2.0/3.0
            files, repair anomalous spikes, harmonise API RP 66 mnemonics, and certify regulatory
            compliance in seconds.
          </p>

          <div className="pt-3 sm:pt-4 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-3.5 w-full max-w-md mx-auto sm:max-w-none">
            <Link
              href="#book-demo"
              className="btn-apple-primary w-full sm:w-auto text-sm sm:text-base px-7 py-3 sm:px-8 sm:py-3.5 shadow-lg shadow-emerald-500/25"
            >
              <span>Book a Technical Demo</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </Link>
            <Link
              href="#capabilities"
              className="btn-apple-secondary w-full sm:w-auto text-sm sm:text-base px-6 py-3 sm:px-7 sm:py-3.5"
            >
              <span>Explore Capability Pillars</span>
            </Link>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 flex items-center justify-center gap-2 pt-1 font-medium">
            <ShieldCheck
              className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"
              aria-hidden="true"
            />
            <span>
              Enterprise SLA • On-Premise / Private Cloud Deployment • NUPRC &amp; API RP 66
              Compliant
            </span>
          </p>
        </div>

        {/* Dynamic Interactive Laptop Slideshow Showcase */}
        <div
          className="mt-10 sm:mt-14 relative max-w-5xl mx-auto"
          onMouseEnter={() => setIsPaused(true)}
          onMouseLeave={() => setIsPaused(false)}
        >
          {/* Laptop Lid Housing */}
          <div className="relative rounded-[22px] sm:rounded-[28px] bg-slate-950 dark:bg-slate-900 p-2 sm:p-3.5 shadow-2xl shadow-black/60 border border-slate-700/60 ring-1 ring-white/10">
            {/* Top Display Bezel with Chrome & Dynamic Status */}
            <div className="flex items-center justify-between pb-2 px-2 sm:px-3">
              <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0" aria-hidden="true">
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-[#ff5f57] border border-[#e0443e] inline-block shadow-sm" />
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-[#febc2e] border border-[#d89e24] inline-block shadow-sm" />
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-[#28c840] border border-[#1aab29] inline-block shadow-sm" />
              </div>

              {/* Dynamic URL Bar (Desktop) */}
              <div className="hidden sm:flex items-center space-x-2 px-3 py-0.5 rounded-full bg-slate-900/90 border border-slate-800 text-[11px] font-mono transition-colors duration-300 max-w-sm truncate shadow-xs">
                <Lock className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
                <span className="text-slate-300 font-medium truncate">{currentSlide.url}</span>
                <span className="text-slate-600 shrink-0">|</span>
                <span className="text-cyan-400 font-bold uppercase tracking-wider shrink-0">
                  {currentSlide.badge}
                </span>
              </div>

              {/* Play/Pause & Slide counter */}
              <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsPaused(!isPaused)}
                  className="text-slate-400 hover:text-white transition-colors p-1"
                  title={isPaused ? "Resume slideshow" : "Pause slideshow"}
                  aria-label={isPaused ? "Resume slideshow" : "Pause slideshow"}
                >
                  {isPaused ? (
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
                <div className="text-[11px] font-mono text-slate-400">
                  <span className="text-white font-bold">{currentSlideIndex + 1}</span>
                  <span className="text-slate-500">/</span>
                  <span>{HERO_SLIDES.length}</span>
                </div>
              </div>
            </div>

            {/* Laptop Display Screen Area with Touch Swipe */}
            <div
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
              className="relative rounded-2xl overflow-hidden aspect-[16/9] bg-slate-950 group border border-slate-800/80 shadow-inner select-none cursor-grab active:cursor-grabbing"
            >
              <div className="absolute inset-0 w-full h-full">
                {/* Optimized WebP/AVIF LCP Image (always rendered immediately on mobile & desktop) */}
                <Image
                  key={currentSlide.id}
                  src={currentSlide.image}
                  alt={currentSlide.alt}
                  fill
                  priority={currentSlideIndex === 0}
                  fetchPriority={currentSlideIndex === 0 ? "high" : "auto"}
                  sizes="(max-width: 640px) 95vw, (max-width: 1024px) 90vw, 1000px"
                  className="object-cover object-top pointer-events-none"
                />

                {/* Desktop-only progressive video enhancement (never downloaded on mobile) */}
                {currentSlide.video && enableDesktopVideo && (
                  <video
                    key={currentSlide.video}
                    ref={(el) => {
                      if (el) {
                        el.muted = true;
                        el.defaultMuted = true;
                        el.play().catch(() => {});
                      }
                    }}
                    src={currentSlide.video}
                    poster={currentSlide.image}
                    autoPlay
                    loop
                    muted
                    playsInline
                    preload="metadata"
                    aria-label={currentSlide.alt}
                    className="absolute inset-0 w-full h-full object-cover object-center pointer-events-none"
                  />
                )}

                {/* Subtle Top Vignette */}
                <div
                  className="absolute inset-0 bg-gradient-to-t from-slate-950/40 via-transparent to-black/20 pointer-events-none"
                  aria-hidden="true"
                />
              </div>

              {/* Next/Prev Arrow Controls — desktop hover */}
              <button
                type="button"
                onClick={handlePrev}
                aria-label="Previous slide"
                className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-950/70 hover:bg-slate-900 border border-slate-700/80 text-white items-center justify-center backdrop-blur-md opacity-0 group-hover:opacity-100 transition-opacity duration-200 shadow-xl"
              >
                <ChevronLeft className="w-5 h-5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={handleNext}
                aria-label="Next slide"
                className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-950/70 hover:bg-slate-900 border border-slate-700/80 text-white items-center justify-center backdrop-blur-md opacity-0 group-hover:opacity-100 transition-opacity duration-200 shadow-xl"
              >
                <ChevronRight className="w-5 h-5" aria-hidden="true" />
              </button>

              {/* Status Overlay Tagline & Badges */}
              <div className="absolute bottom-2.5 left-2.5 right-2.5 sm:bottom-4 sm:left-4 sm:right-4 z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 pointer-events-none">
                <div className="flex items-center gap-2 px-2.5 py-1.5 sm:px-3.5 sm:py-2 rounded-lg sm:rounded-xl bg-slate-950/90 backdrop-blur-md border border-slate-700/70 text-white text-[11px] sm:text-xs shadow-2xl max-w-[88%] sm:max-w-none">
                  <span
                    className={`w-2 h-2 rounded-full ${accent.indicator} shrink-0`}
                    aria-hidden="true"
                  />
                  <span className="font-bold tracking-tight truncate">{currentSlide.title}</span>
                  <span className="hidden sm:inline text-slate-400" aria-hidden="true">
                    &bull;
                  </span>
                  <span className="hidden sm:inline text-slate-300 font-normal truncate max-w-md">
                    {currentSlide.tagline}
                  </span>
                </div>

                {/* Highlights Chips (Desktop Only) */}
                <div className="hidden lg:flex items-center gap-1.5">
                  {currentSlide.highlights.slice(0, 2).map((item, idx) => (
                    <span
                      key={idx}
                      className="px-2.5 py-1 rounded-lg bg-slate-950/80 backdrop-blur-md border border-slate-800 text-[11px] font-medium text-slate-300 shadow-md flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" aria-hidden="true" />
                      <span>{item}</span>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Laptop Base / Deck Edge & Thumb Notch */}
          <div
            className="relative mx-auto w-[92%] sm:w-[94%] h-3 sm:h-4 bg-gradient-to-b from-slate-700 via-slate-800 to-slate-900 rounded-b-2xl shadow-xl border-t border-slate-600/50 flex items-center justify-center"
            aria-hidden="true"
          >
            <div className="w-20 sm:w-32 h-1 bg-slate-950/80 rounded-b-md border-b border-slate-600/30" />
          </div>

          {/* Mobile Pagination Dot Indicators */}
          <div className="flex sm:hidden justify-center items-center gap-2 mt-3">
            {HERO_SLIDES.map((slide, i) => (
              <button
                key={slide.id}
                type="button"
                onClick={() => goToSlide(i)}
                aria-label={`Go to slide ${i + 1}: ${slide.name}`}
                aria-current={i === currentSlideIndex ? "true" : undefined}
                className={`h-2 rounded-full transition-all duration-300 ${
                  i === currentSlideIndex
                    ? `w-6 ${accent.indicator}`
                    : "w-2 bg-slate-400/40 hover:bg-slate-400/70"
                }`}
              />
            ))}
          </div>

          {/* Soft Bottom Ambient Glow */}
          <div
            className={`absolute -bottom-8 left-1/2 -translate-x-1/2 w-3/4 h-14 bg-gradient-to-r ${accent.glow} blur-3xl pointer-events-none rounded-full transition-opacity duration-700`}
            aria-hidden="true"
          />

          {/* Interactive Slide Switcher Navigation Bar */}
          <div className="mt-4 sm:mt-8 flex items-center gap-2 sm:gap-3 overflow-x-auto no-scrollbar py-2 px-1 sm:px-0 sm:justify-center sm:flex-wrap">
            {HERO_SLIDES.map((slide, idx) => {
              const isActive = idx === currentSlideIndex;
              const slideAccent = ACCENT_STYLES[slide.accent];
              return (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => goToSlide(idx)}
                  aria-pressed={isActive}
                  className={`hero-switcher-btn shrink-0 relative flex items-center gap-2 px-3 py-1.5 sm:px-4 sm:py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors duration-200 border ${
                    isActive
                      ? "hero-switcher-btn-active bg-white text-stone-900 border-stone-300 shadow-md shadow-stone-900/5 dark:bg-slate-900 dark:text-white dark:border-slate-700 dark:shadow-xl dark:shadow-black/40"
                      : "bg-white/85 text-stone-700 border-stone-200/90 hover:bg-white hover:text-stone-950 hover:border-stone-300 shadow-2xs dark:bg-slate-900/60 dark:text-slate-400 dark:border-slate-800 dark:hover:bg-slate-900 dark:hover:text-white dark:hover:border-slate-700"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full transition-transform duration-300 shrink-0 ${
                      isActive
                        ? `${slideAccent.indicator} scale-125 ring-2 ring-current/25`
                        : `${slideAccent.indicator} opacity-70`
                    }`}
                    aria-hidden="true"
                  />
                  <span className="font-medium tracking-tight whitespace-nowrap">
                    {slide.name}
                  </span>

                  {/* GPU-Composited CSS Progress Bar (transform: scaleX — zero JS interval!) */}
                  {isActive && !isPaused && (
                    <div
                      className="absolute bottom-0 left-2 right-2 h-[2px] bg-stone-200 dark:bg-slate-800 rounded-full overflow-hidden"
                      aria-hidden="true"
                    >
                      <div
                        key={`progress-${slide.id}-${currentSlideIndex}`}
                        className={`h-full w-full origin-left ${slideAccent.indicator} hero-progress-bar`}
                        style={{ animationDuration: `${slideDurationMs}ms` }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Social Proof Metric Bar */}
        <div className="mt-12 sm:mt-16 grid grid-cols-2 md:grid-cols-4 gap-4 sm:gap-6 pt-8 sm:pt-10 border-t border-stone-300/70 dark:border-slate-800/80 text-center">
          <div>
            <span className="text-2xl sm:text-3xl font-extrabold text-amber-600 dark:text-amber-400">
              10,000+
            </span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">
              LAS Files Processed
            </span>
          </div>
          <div>
            <span className="text-2xl sm:text-3xl font-extrabold text-emerald-600 dark:text-emerald-400">
              99.4%
            </span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">
              Mnemonic Accuracy
            </span>
          </div>
          <div>
            <span className="text-2xl sm:text-3xl font-extrabold text-blue-600 dark:text-blue-400">
              &lt; 3 Secs
            </span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">
              Audit Generation Time
            </span>
          </div>
          <div>
            <span className="text-2xl sm:text-3xl font-extrabold text-violet-600 dark:text-purple-400">
              100%
            </span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">
              Multi-Tenant Data Isolation
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
