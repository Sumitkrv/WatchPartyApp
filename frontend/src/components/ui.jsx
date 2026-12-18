import { createElement, useEffect, useId, useRef } from "react"
import { Link } from "react-router"
import { LuCircleAlert, LuEllipsis, LuLoaderCircle, LuPlay } from "react-icons/lu"

const ACTIONS = {
  primary: "action-primary", secondary: "action-secondary", quiet: "action-quiet", danger: "action-danger"
}

export function Button({ variant = "secondary", iconOnly = false, busy = false, className = "", disabled, type = "button", children, ...props }) {
  return (
    <button
      {...props}
      type={type}
      disabled={disabled || busy}
      className={`action ${ACTIONS[variant]} ${iconOnly ? "action-icon" : ""} ${className}`}
    >
      {busy && <LuLoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />}
      {children}
    </button>
  )
}

export function ActionLink({ to, variant = "secondary", className = "", ...props }) {
  const shared = { ...props, className: `action ${ACTIONS[variant]} ${className}` }
  return to ? <Link {...shared} to={to} /> : <a {...shared} />
}

export function Input({ label, className = "", ...props }) {
  return label ? (
    <label className={`block min-w-0 space-y-2 ${className}`}>
      <span className="block text-sm font-medium text-ink">{label}</span>
      <input {...props} className="input" />
    </label>
  ) : <input {...props} className={`input ${className}`} />
}

export function Card({ as: Tag = "section", className = "", ...props }) {
  return createElement(Tag, { ...props, className: `panel ${className}` })
}

const DOTS = {
  connected: "bg-emerald-400", waiting: "bg-amber-300", error: "bg-rose-400", neutral: "bg-[#aaa5c1]"
}

export function Status({ tone = "neutral", announce = false, children }) {
  return (
    <span role={announce ? "status" : undefined} className="inline-flex min-w-0 items-center gap-2 rounded-full border border-edge bg-canvas px-2.5 py-1 text-xs font-medium text-muted">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOTS[tone]}`} />
      {children}
    </span>
  )
}

export function Notice({ children, id }) {
  return (
    <p id={id} role="alert" className="flex min-w-0 items-start gap-2 rounded-lg border border-rose-400/40 bg-rose-950/30 px-3 py-2 text-sm text-rose-200">
      <LuCircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

export function Avatar({ name, className = "" }) {
  const parts = name.trim().split(/\s+/)
  const initials = parts.slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase()
  return (
    <span aria-hidden="true" className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-accent/25 bg-[#302751] text-xs font-bold text-accent ${className}`}>
      {initials || "?"}
    </span>
  )
}

export function RoleBadge({ role }) {
  const appearance = role === "host" ? "bg-[#352859] text-[#d9caff]" : role === "moderator" ? "bg-[#233354] text-[#c2d4ff]" : "bg-raised text-muted"
  return <span className={`rounded-md px-1.5 py-0.5 text-[0.67rem] font-semibold capitalize ${appearance}`}>{role}</span>
}

export function Brand({ link = true }) {
  const Tag = link ? Link : "span"
  return (
    <Tag {...(link ? { to: "/", "aria-label": "Watch Party home" } : {})} className="inline-flex shrink-0 items-center gap-2.5 rounded-lg text-xl font-bold tracking-[-.055em]">
      <span aria-hidden="true" className="grid size-9 place-items-center rounded-[0.7rem] bg-primary text-white">
        <LuPlay className="ml-0.5 size-[1.05rem] fill-current" />
      </span>
      <span>Watch<span className="text-accent">Party</span></span>
    </Tag>
  )
}

export function Dropdown({ label, disabled, children }) {
  const detailsRef = useRef(null)
  const triggerRef = useRef(null)

  function close(restoreFocus) {
    detailsRef.current.open = false
    if (restoreFocus) triggerRef.current.focus()
  }

  return (
    <details
      className="relative shrink-0"
      ref={detailsRef}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) close(false)
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.preventDefault()
          close(true)
        }
      }}
    >
      <summary
        ref={triggerRef}
        aria-label={label}
        aria-disabled={disabled || undefined}
        onClick={event => { if (disabled) event.preventDefault() }}
        className="action action-quiet action-icon cursor-pointer list-none aria-disabled:opacity-50 [&::-webkit-details-marker]:hidden"
      >
        <LuEllipsis aria-hidden="true" />
      </summary>
      <div
        className="absolute right-0 z-20 mt-1 grid w-40 gap-0.5 rounded-xl border border-edge bg-[#242235] p-1 shadow-xl"
        onClick={event => { if (event.target.closest("button")) close(true) }}
      >
        {children}
      </div>
    </details>
  )
}

export function ConfirmDialog({ title, description, action, onConfirm, onCancel }) {
  const titleId = useId()
  const descriptionId = useId()
  const cancelRef = useRef(null)

  useEffect(() => {
    const previous = document.activeElement
    cancelRef.current?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])

  return (
    <dialog
      open
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="static m-0 w-full max-w-none space-y-3 rounded-xl border border-rose-400/40 bg-[#261b2a] p-4 text-ink"
      onKeyDown={event => { if (event.key === "Escape") onCancel() }}
    >
      <h3 id={titleId} className="break-words font-semibold">{title}</h3>
      <p id={descriptionId} className="break-words text-sm text-muted">{description}</p>
      <div className="flex flex-wrap gap-2">
        <Button ref={cancelRef} onClick={onCancel}>Cancel</Button>
        <Button variant="danger" onClick={onConfirm}>{action}</Button>
      </div>
    </dialog>
  )
}
