"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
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
import { motion, AnimatePresence } from "framer-motion";
import { ScrollReveal, StaggerContainer, StaggerItem } from "./scroll-reveal";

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
    image: "/brand/hero-wireline-viewer.png",
    video: "/brand/hero-3d-borehole.mp4",
    alt: "WellQCPlus Interactive 3D Borehole Cylinder and Caliper Washout Mesh with Petrel Log Ribbons",
    accent: "cyan",
    tagline: "360° rotatable WebGL borehole cylinder with lithology color mapping, caliper washout mesh, radial GR/RT fins, and depth horizon slicing",
    highlights: ["360° WebGL Borehole Cylinder", "Radial GR & RT Log Ribbons", "Caliper Washout 3D Mesh"],
  },
  {
    id: "wireline-viewer",
    name: "Wireline Log Viewer",
    title: "Calibrated Multi-Track Wireline Viewer",
    category: "Primary Workstation",
    badge: "TUJA 2 • Scale 1:500 Wireline",
    url: "wellqc.internal/wells/tuja-2/viewer",
    image: "/brand/hero-wireline-viewer.png",
    alt: "WellQC Calibrated Multi-Track Wireline Log Workstation showing TUJA 2 Borehole Log with GR, RT, and CALI tracks",
    accent: "emerald",
    tagline: "Interactive multi-track wireline display with calibrated API scales, logarithmic resistivity decades, and live depth cursor",
    highlights: ["Calibrated Tracks (GR, RT, CALI)", "Live Depth Cursor & Telemetry Tooltip", "Depth Range 1989.7m – 3711.2m"],
  },
  {
    id: "anomaly-detection",
    name: "Quality Anomalies",
    title: "18-Point Petrophysical Anomaly Detection",
    category: "Petrophysical QA Engine",
    badge: "187 Anomalies Detected",
    url: "wellqc.internal/wells/tuja-2/anomalies",
    image: "/brand/hero-quality-anomalies.jpg",
    alt: "WellQC Quality Anomalies Detection Engine displaying 187 detected wireline anomalies with automated remediation",
    accent: "cyan",
    tagline: "Real-time identification of impossible physical bounds, sensor flatlines, DT sonic spikes, and non-standard mnemonics",
    highlights: ["187 Anomalies Detected & Classified", "Direct 'Clean in QA Engine' Action", "Audited Remediation Recommendations"],
  },
  {
    id: "subsurface-analytics",
    name: "Subsurface Analytics",
    title: "Petrophysical Analytics & Quality Benchmarks",
    category: "Subsurface Intelligence",
    badge: "Basin & Fleet Analytics",
    url: "wellqc.internal/analytics",
    image: "/brand/hero-analytics.jpg",
    alt: "WellQC Petrophysical Analytics and Subsurface Quality Benchmarks displaying fleet scores, operator benchmarks, and anomaly aggregation",
    accent: "purple",
    tagline: "Live subsurface intelligence aggregating fleet quality scores, operator benchmarks, and critical anomalies across all basins",
    highlights: ["Operator Quality Benchmarking", "Fleet Anomaly Aggregation", "Regional Basin Intelligence"],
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

export function HeroSection() {
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const [slideDirection, setSlideDirection] = useState<1 | -1>(1);
  const [isPaused, setIsPaused] = useState(false);
  const [autoplayProgress, setAutoplayProgress] = useState(0);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);

  const currentSlide = HERO_SLIDES[currentSlideIndex];
  const accent = ACCENT_STYLES[currentSlide.accent];
  const SLIDE_DURATION = currentSlide.video ? 12000 : 5000; // 12s for 3D video showcase, 5s for static slides
  const TICK_INTERVAL = 50;

  const handleNext = useCallback(() => {
    setSlideDirection(1);
    setCurrentSlideIndex((prev) => (prev + 1) % HERO_SLIDES.length);
    setAutoplayProgress(0);
  }, []);

  const handlePrev = useCallback(() => {
    setSlideDirection(-1);
    setCurrentSlideIndex((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length);
    setAutoplayProgress(0);
  }, []);

  const goToSlide = (idx: number) => {
    setSlideDirection(idx >= currentSlideIndex ? 1 : -1);
    setCurrentSlideIndex(idx);
    setAutoplayProgress(0);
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

  // Autoplay timer
  useEffect(() => {
    if (isPaused) return;

    const timer = setInterval(() => {
      setAutoplayProgress((prev) => {
        const next = prev + (TICK_INTERVAL / SLIDE_DURATION) * 100;
        if (next >= 100) {
          handleNext();
          return 0;
        }
        return next;
      });
    }, TICK_INTERVAL);

    return () => clearInterval(timer);
  }, [isPaused, handleNext, SLIDE_DURATION]);

  return (
    <section
      id="home"
      className="relative pt-28 pb-16 md:pt-44 md:pb-32 overflow-hidden border-b border-slate-200/70 dark:border-slate-800/60"
    >
      {/* Background Dynamic Ambient Glows */}
      <div className={`absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[700px] h-[700px] bg-gradient-to-tr ${accent.glow} rounded-full blur-[140px] pointer-events-none transition-all duration-1000`} />
      <div className="absolute top-1/3 left-10 w-[300px] h-[300px] bg-emerald-500/5 dark:bg-emerald-500/10 rounded-full blur-[100px] pointer-events-none" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        <div className="text-center max-w-4xl mx-auto space-y-5 sm:space-y-6">
          {/* Pill Badge */}
          <ScrollReveal direction="down" delay={0.1} distance={20}>
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs font-semibold tracking-wide uppercase shadow-inner">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>Next-Gen Petrophysical Quality Assurance</span>
            </div>
          </ScrollReveal>

          {/* Main Headline */}
          <ScrollReveal direction="up" delay={0.2} distance={30}>
            <h1 className="hero-heading text-3xl sm:text-6xl lg:text-7xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.18] sm:leading-[1.15]">
              Automated Well Log <br />
              <span className="bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 dark:from-emerald-400 dark:via-teal-300 dark:to-cyan-400 bg-clip-text text-transparent">
                Quality Assurance &amp; Standardisation
              </span>
            </h1>
          </ScrollReveal>

          {/* Subtitle */}
          <ScrollReveal direction="up" delay={0.3} distance={24}>
            <p className="text-base sm:text-xl text-slate-600 dark:text-slate-300 font-normal leading-relaxed max-w-3xl mx-auto px-2 sm:px-0">
              Autonomous subsurface data assurance for oil &amp; gas operators. Validate LAS 2.0/3.0 files, repair anomalous spikes, harmonise API RP 66 mnemonics, and certify regulatory compliance in seconds.
            </p>
          </ScrollReveal>

          {/* CTA Buttons — Enterprise Technical Consultation Pair */}
          <ScrollReveal direction="up" delay={0.4} distance={20}>
            <div className="pt-3 sm:pt-4 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-3.5 w-full max-w-md mx-auto sm:max-w-none">
              <Link
                href="#book-demo"
                className="btn-apple-primary w-full sm:w-auto text-sm sm:text-base px-7 py-3 sm:px-8 sm:py-3.5 shadow-lg shadow-emerald-500/25"
              >
                <span>Book a Technical Demo</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </Link>
              <Link
                href="#capabilities"
                className="btn-apple-secondary w-full sm:w-auto text-sm sm:text-base px-6 py-3 sm:px-7 sm:py-3.5"
              >
                <span>Explore Capability Pillars</span>
              </Link>
            </div>
          </ScrollReveal>

          {/* Freemium Trust Note */}
          <ScrollReveal direction="up" delay={0.5} distance={16}>
            <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2 pt-1 font-medium">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Enterprise SLA • On-Premise / Private Cloud Deployment • NUPRC &amp; API RP 66 Compliant</span>
            </p>
          </ScrollReveal>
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
              <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0">
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-[#ff5f57] border border-[#e0443e] inline-block shadow-sm" />
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-[#febc2e] border border-[#d89e24] inline-block shadow-sm" />
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-[#28c840] border border-[#1aab29] inline-block shadow-sm" />
              </div>

              {/* Dynamic URL Bar (Hidden on Mobile to ensure rock-solid alignment) */}
              <div className="hidden sm:flex items-center space-x-2 px-3 py-0.5 rounded-full bg-slate-900/90 border border-slate-800 text-[11px] font-mono transition-colors duration-300 max-w-sm truncate shadow-xs">
                <Lock className="w-3 h-3 text-emerald-400 shrink-0" />
                <span className="text-slate-300 font-medium truncate">{currentSlide.url}</span>
                <span className="text-slate-600 shrink-0">|</span>
                <span className="text-cyan-400 font-bold uppercase tracking-wider shrink-0">{currentSlide.badge}</span>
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
                  {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                </button>
                <div className="text-[11px] font-mono text-slate-400">
                  <span className="text-white font-bold">{currentSlideIndex + 1}</span>
                  <span className="text-slate-600">/</span>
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
              <AnimatePresence initial={false} custom={slideDirection} mode="sync">
                <motion.div
                  key={currentSlide.id}
                  custom={slideDirection}
                  variants={{
                    enter: (dir: number) => ({
                      opacity: 0,
                      x: dir * 28,
                      scale: 1.02,
                    }),
                    center: {
                      opacity: 1,
                      x: 0,
                      scale: 1,
                    },
                    exit: (dir: number) => ({
                      opacity: 0,
                      x: dir * -28,
                      scale: 0.99,
                    }),
                  }}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{
                    opacity: { duration: 0.65, ease: [0.22, 1, 0.36, 1] },
                    x: { duration: 0.75, ease: [0.22, 1, 0.36, 1] },
                    scale: { duration: 0.85, ease: [0.22, 1, 0.36, 1] },
                  }}
                  className="absolute inset-0 w-full h-full will-change-transform"
                >
                  {currentSlide.video ? (
                    <video
                      key={currentSlide.video}
                      src={currentSlide.video}
                      poster={currentSlide.image}
                      autoPlay
                      loop
                      muted
                      playsInline
                      preload="auto"
                      aria-label={currentSlide.alt}
                      className="w-full h-full object-cover object-center pointer-events-none"
                    />
                  ) : (
                    <img
                      src={currentSlide.image}
                      alt={currentSlide.alt}
                      className="w-full h-full object-cover object-top pointer-events-none"
                    />
                  )}

                  {/* Subtle Top Vignette */}
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/40 via-transparent to-black/20 pointer-events-none" />
                </motion.div>
              </AnimatePresence>

              {/* Next/Prev Arrow Controls — desktop hover */}
              <button
                type="button"
                onClick={handlePrev}
                aria-label="Previous slide"
                className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-950/70 hover:bg-slate-900 border border-slate-700/80 text-white items-center justify-center backdrop-blur-md opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-105 shadow-xl"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={handleNext}
                aria-label="Next slide"
                className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-950/70 hover:bg-slate-900 border border-slate-700/80 text-white items-center justify-center backdrop-blur-md opacity-0 group-hover:opacity-100 transition-all duration-200 hover:scale-105 shadow-xl"
              >
                <ChevronRight className="w-5 h-5" />
              </button>

              {/* Status Overlay Tagline & Badges — smoothly animated per slide */}
              <AnimatePresence mode="wait">
                <motion.div
                  key={`caption-${currentSlide.id}`}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute bottom-2.5 left-2.5 right-2.5 sm:bottom-4 sm:left-4 sm:right-4 z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-2 pointer-events-none"
                >
                  <div className="flex items-center gap-2 px-2.5 py-1.5 sm:px-3.5 sm:py-2 rounded-lg sm:rounded-xl bg-slate-950/90 backdrop-blur-md border border-slate-700/70 text-white text-[11px] sm:text-xs shadow-2xl max-w-[88%] sm:max-w-none">
                    <span className={`w-2 h-2 rounded-full ${accent.indicator} animate-pulse shrink-0`} />
                    <span className="font-bold tracking-tight truncate">{currentSlide.title}</span>
                    <span className="hidden sm:inline text-slate-500">&bull;</span>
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
                        <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                        <span>{item}</span>
                      </span>
                    ))}
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>
          </div>

          {/* Laptop Base / Deck Edge & Thumb Notch */}
          <div className="relative mx-auto w-[92%] sm:w-[94%] h-3 sm:h-4 bg-gradient-to-b from-slate-700 via-slate-800 to-slate-900 rounded-b-2xl shadow-xl border-t border-slate-600/50 flex items-center justify-center">
            <div className="w-20 sm:w-32 h-1 bg-slate-950/80 rounded-b-md border-b border-slate-600/30" />
          </div>

          {/* Mobile Pagination Dot Indicators */}
          <div className="flex sm:hidden justify-center items-center gap-1.5 mt-3">
            {HERO_SLIDES.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => goToSlide(i)}
                aria-label={`Go to slide ${i + 1}`}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i === currentSlideIndex
                    ? `w-6 ${accent.indicator}`
                    : "w-1.5 bg-slate-400/30 hover:bg-slate-400/60"
                }`}
              />
            ))}
          </div>

          {/* Soft Bottom Ambient Glow */}
          <div className={`absolute -bottom-8 left-1/2 -translate-x-1/2 w-3/4 h-14 bg-gradient-to-r ${accent.glow} blur-3xl pointer-events-none rounded-full transition-all duration-1000`} />

          {/* Interactive Slide Switcher Navigation Bar (Smooth Touch Scroll on Mobile) */}
          <div className="mt-4 sm:mt-8 flex items-center gap-2 sm:gap-3 overflow-x-auto no-scrollbar py-2 px-1 sm:px-0 sm:justify-center sm:flex-wrap">
            {HERO_SLIDES.map((slide, idx) => {
              const isActive = idx === currentSlideIndex;
              const slideAccent = ACCENT_STYLES[slide.accent];
              return (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => goToSlide(idx)}
                  className={`hero-switcher-btn shrink-0 relative flex items-center gap-2 px-3 py-1.5 sm:px-4 sm:py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all duration-300 border ${
                    isActive
                      ? "hero-switcher-btn-active bg-white text-stone-900 border-stone-300 shadow-md shadow-stone-900/5 scale-[1.02] dark:bg-slate-900 dark:text-white dark:border-slate-700 dark:shadow-xl dark:shadow-black/40"
                      : "bg-white/85 text-stone-700 border-stone-200/90 hover:bg-white hover:text-stone-950 hover:border-stone-300 shadow-2xs dark:bg-slate-900/60 dark:text-slate-400 dark:border-slate-800 dark:hover:bg-slate-900 dark:hover:text-white dark:hover:border-slate-700"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full transition-transform duration-300 shrink-0 ${
                      isActive
                        ? `${slideAccent.indicator} scale-125 ring-2 ring-current/25`
                        : `${slideAccent.indicator} opacity-70`
                    }`}
                  />
                  <span className="font-medium tracking-tight whitespace-nowrap">
                    {slide.name}
                  </span>

                  {/* Active Slide Progress Bar */}
                  {isActive && !isPaused && (
                    <div className="absolute bottom-0 left-2 right-2 h-[2px] bg-stone-200 dark:bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${slideAccent.indicator} transition-all duration-75 ease-linear`}
                        style={{ width: `${autoplayProgress}%` }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Social Proof Metric Bar */}
        <StaggerContainer
          staggerChildren={0.15}
          className="mt-12 sm:mt-16 grid grid-cols-2 md:grid-cols-4 gap-4 sm:gap-6 pt-8 sm:pt-10 border-t border-stone-300/70 dark:border-slate-800/80 text-center"
        >
          <StaggerItem direction="up" distance={20}>
            <span className="text-2xl sm:text-3xl font-extrabold text-amber-600 dark:text-amber-400">10,000+</span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">LAS Files Processed</span>
          </StaggerItem>
          <StaggerItem direction="up" distance={20}>
            <span className="text-2xl sm:text-3xl font-extrabold text-emerald-600 dark:text-emerald-400">99.4%</span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">Mnemonic Accuracy</span>
          </StaggerItem>
          <StaggerItem direction="up" distance={20}>
            <span className="text-2xl sm:text-3xl font-extrabold text-blue-600 dark:text-blue-400">&lt; 3 Secs</span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">Audit Generation Time</span>
          </StaggerItem>
          <StaggerItem direction="up" distance={20}>
            <span className="text-2xl sm:text-3xl font-extrabold text-violet-600 dark:text-purple-400">100%</span>
            <span className="block text-xs sm:text-sm text-stone-700 dark:text-slate-400 mt-1 font-medium">Multi-Tenant Data Isolation</span>
          </StaggerItem>
        </StaggerContainer>
      </div>
    </section>
  );
}
