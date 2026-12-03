import dynamic from "next/dynamic";
import { LandingNavbar } from "@/components/landing-navbar";
import { HeroSection } from "@/components/landing/hero-section";

const AboutSection = dynamic(
  () => import("@/components/landing/about-section").then((mod) => mod.AboutSection)
);
const ServicesSection = dynamic(
  () => import("@/components/landing/services-section").then((mod) => mod.ServicesSection)
);
const BookDemoSection = dynamic(
  () => import("@/components/landing/book-demo-section").then((mod) => mod.BookDemoSection)
);
const ContactSection = dynamic(
  () => import("@/components/landing/contact-section").then((mod) => mod.ContactSection)
);
const LandingFooter = dynamic(
  () => import("@/components/landing/footer").then((mod) => mod.LandingFooter)
);

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-wellqc-dark text-wellqc-text font-sans selection:bg-emerald-500 selection:text-slate-950 transition-colors duration-200">
      <LandingNavbar />
      <main>
        <HeroSection />
        <AboutSection />
        <ServicesSection />
        <BookDemoSection />
        <ContactSection />
      </main>
      <LandingFooter />
    </div>
  );
}
