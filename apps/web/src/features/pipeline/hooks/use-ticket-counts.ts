import { createServerFn } from "@tanstack/react-start"
import { env } from "cloudflare:workers"
import { createDb } from "@workspace/db"
import { requireAnyPermission } from "@/lib/auth"
import { COUNTER, readCount } from "@/lib/counts"
import { withSafeErrors } from "@/lib/errors"

export const getPendingTicketCount = createServerFn()
  .validator((data: { workspaceId: string }) => data)
  .handler(
    withSafeErrors(async ({ data }) => {
      await requireAnyPermission(data.workspaceId, ["view_pipeline", "manage_tickets"])
      const db = createDb(env.DB)
      const count = await readCount(db, data.workspaceId, COUNTER.ticketsPending)
      return { pending: count.total }
    })
  )
