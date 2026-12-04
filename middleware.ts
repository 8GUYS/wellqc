import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const authFormPaths = ["/login", "/register", "/forgot-password", "/reset-password"];
const publicVerificationPaths = ["/verify-email", "/verify-email-pending"];
const publicGeneralPaths = ["/", "/pricing", "/privacy", "/terms", "/offline", "/manifest.json", "/manifest.webmanifest"];

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get("wellqc_session")?.value);

  // Static assets, public brand media, PWA files, crawler/agent metadata, fonts, and team photos must always bypass auth middleware
  if (
    pathname.startsWith("/brand/") ||
    pathname.startsWith("/team/") ||
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/.well-known/") ||
    pathname === "/sw.js" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname === "/llms.txt" ||
    pathname === "/ai-catalog.json" ||
    pathname === "/manifest.json" ||
    pathname === "/manifest.webmanifest" ||
    /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|webmanifest|woff|woff2|mp4|webm|ogg|mov|m4v|txt|xml)$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  // If user is on login/register and already logged in, send to dashboard
  if (authFormPaths.includes(pathname) && hasSession) {
    return NextResponse.redirect(new URL("/upload", request.url));
  }

  // Verification routes and public pages are accessible without session
  if (publicVerificationPaths.includes(pathname) || publicGeneralPaths.includes(pathname)) {
    return NextResponse.next();
  }

  // All other pages require an authenticated session
  if (!authFormPaths.includes(pathname) && !hasSession) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|brand/|\\.well-known/|favicon.ico|sw.js|robots.txt|sitemap.xml|llms.txt|ai-catalog.json|manifest.json|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|woff|woff2|mp4|webm|ogg|mov|m4v|txt|xml)$).*)",
  ],
};
