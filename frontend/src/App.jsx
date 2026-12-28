import { Navigate, Route, Routes, useLocation } from "react-router"
import { LuArrowUpRight } from "react-icons/lu"
import Home from "./pages/Home"
import WatchRoom from "./pages/WatchRoom"
import { ActionLink, Brand } from "./components/ui"
import { ROOM_ROUTE } from "./roomRequests"

export default function App() {
  const isHome = useLocation().pathname === "/"
  return (
    <>
      <a href="#main-content" className="sr-only rounded-lg bg-surface px-4 py-2 focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-30">Skip to content</a>
      <header className="border-b border-edge/70 bg-canvas">
        <div className={`${isHome ? "page-width" : "room-width"} flex min-h-16 items-center justify-between gap-4 sm:min-h-[4.75rem]`}>
          <Brand link={isHome} />
          {isHome && (
            <nav aria-label="Main navigation" className="flex items-center gap-5 text-sm font-semibold sm:gap-7">
              <a className="hidden rounded text-muted hover:text-ink sm:block" href="#features">Features</a>
              <a className="hidden rounded text-muted hover:text-ink sm:block" href="#how-it-works">How it works</a>
              <ActionLink href="#start">Get started <LuArrowUpRight aria-hidden="true" /></ActionLink>
            </nav>
          )}
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path={ROOM_ROUTE} element={<WatchRoom />} />
          <Route path="/room/*" element={<WatchRoom />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  )
}
