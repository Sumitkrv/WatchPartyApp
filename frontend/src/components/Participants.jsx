import { useState } from "react"
import { LuUserRoundMinus, LuShieldCheck, LuCrown } from "react-icons/lu"
import { Avatar, Button, ConfirmDialog, Dropdown, RoleBadge } from "./ui"

export default function Participants({ users, userId, role, controlsEnabled, onModerate }) {
  const [confirmation, setConfirmation] = useState(null)

  function confirm() {
    const { event, user } = confirmation
    setConfirmation(null)
    void onModerate(event, { targetId: user.id })
  }

  return (
    <div className="space-y-3 p-4">
      <h2 className="font-semibold">Participants <span className="ml-1 text-sm font-normal text-muted">{users.length}</span></h2>
      {confirmation && (
        <ConfirmDialog
          title={confirmation.event === "remove-member" ? `Remove ${confirmation.user.name}?` : `Transfer host to ${confirmation.user.name}?`}
          description={confirmation.event === "remove-member" ? "They will leave this room immediately and cannot rejoin with this guest session." : "You will become a participant and the new host will manage the room."}
          action={confirmation.event === "remove-member" ? "Remove participant" : "Transfer host"}
          onCancel={() => setConfirmation(null)}
          onConfirm={confirm}
        />
      )}
      <ul className="space-y-2">
        {users.map(user => {
          const otherGuest = user.id !== userId && user.role !== "host"
          const canManageRoles = role === "host" && otherGuest
          const canRemove = otherGuest && (role === "host" || (role === "moderator" && user.role === "participant"))
          const reconnecting = user.connectionStatus === "reconnecting"

          return (
            <li key={user.id} className="flex min-w-0 items-center gap-2.5 rounded-xl border border-edge bg-canvas/65 p-2.5">
              <Avatar name={user.name} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <span className="min-w-0 break-words text-sm font-semibold">{user.name}</span>
                  {user.id === userId && <span className="text-xs text-muted">You</span>}
                  <RoleBadge role={user.role} />
                </div>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                  <span aria-hidden="true" className={`size-1.5 rounded-full ${reconnecting ? "bg-amber-300" : "bg-emerald-400"}`} />
                  {reconnecting ? "Reconnecting…" : "Connected"}
                </p>
              </div>
              {(canManageRoles || canRemove) && (
                <Dropdown label={`Moderation actions for ${user.name}`} disabled={!controlsEnabled}>
                  {canManageRoles && (
                    <>
                      <Button variant="quiet" className="w-full justify-start px-2 text-left text-xs" disabled={!controlsEnabled} onClick={() =>
                        onModerate("set-moderator", { targetId: user.id, enabled: user.role !== "moderator" })
                      }>
                        <LuShieldCheck aria-hidden="true" /> {user.role === "moderator" ? "Demote moderator" : "Make moderator"}
                      </Button>
                      <Button variant="quiet" className="w-full justify-start px-2 text-left text-xs" disabled={!controlsEnabled || reconnecting} onClick={() => setConfirmation({ event: "transfer-host", user })}>
                        <LuCrown aria-hidden="true" /> Transfer host
                      </Button>
                    </>
                  )}
                  {canRemove && (
                    <Button variant="quiet" className="w-full justify-start px-2 text-left text-xs text-rose-200" disabled={!controlsEnabled} onClick={() => setConfirmation({ event: "remove-member", user })}>
                      <LuUserRoundMinus aria-hidden="true" /> Remove
                    </Button>
                  )}
                </Dropdown>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
