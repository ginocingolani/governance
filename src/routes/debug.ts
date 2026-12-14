import { WithAuth, auth } from 'decentraland-gatsby/dist/entities/Auth/middleware'
import RequestError from 'decentraland-gatsby/dist/entities/Route/error'
import handleAPI from 'decentraland-gatsby/dist/entities/Route/handle'
import routes from 'decentraland-gatsby/dist/entities/Route/routes'

import { DEBUG_ADDRESSES } from '../constants'
import { restoreMissingUpdatesForumPost } from '../jobs/UpdatesMissingForumPost'
import CacheService from '../services/CacheService'
import { ErrorService } from '../services/ErrorService'
import logger from '../utils/logger'
import { validateDebugAddress } from '../utils/validations'

const FUNCTIONS_MAP: { [key: string]: () => Promise<unknown> } = {
  restoreMissingUpdatesForumPost,
}

export default routes((router) => {
  const withAuth = auth()
  router.get(
    '/debug',
    withAuth,
    handleAPI(async (req: WithAuth) => {
      // Only debug addresses may read the debug-address list; a valid signature from any wallet
      // is not enough. Otherwise this discloses exactly which wallets hold admin powers.
      validateDebugAddress(req.auth)
      return DEBUG_ADDRESSES
    })
  )
  router.post('/debug/report-error', auth({ optional: true }), handleAPI(reportClientError))
  router.post('/debug/trigger', withAuth, handleAPI(triggerFunction))
  router.delete('/debug/invalidate-cache', withAuth, handleAPI(invalidateCache))
})

const MAX_CLIENT_ERROR_MESSAGE_LENGTH = 1000

// This endpoint takes reports from anyone, and they count against the same per-process limit as the server's own
// (ITEMS_PER_MINUTE in ErrorService). Capped at half of it, so a flood of them cannot crowd the server's out.
const MAX_CLIENT_REPORTS_PER_MINUTE = 5
const CLIENT_REPORTS_WINDOW_MS = 60_000
let clientReportsWindowStart = 0
let clientReportsInWindow = 0

function isOverClientReportLimit(): boolean {
  const now = Date.now()
  if (now - clientReportsWindowStart >= CLIENT_REPORTS_WINDOW_MS) {
    clientReportsWindowStart = now
    clientReportsInWindow = 0
  }
  clientReportsInWindow += 1
  return clientReportsInWindow > MAX_CLIENT_REPORTS_PER_MINUTE
}

function reportClientError(req: WithAuth): void {
  // The frontend always sends a message; a report without one says nothing worth recording.
  if (typeof req.body?.message !== 'string' || req.body.message.trim().length === 0) {
    throw new RequestError('A message is required', RequestError.BadRequest)
  }
  const message = req.body.message.slice(0, MAX_CLIENT_ERROR_MESSAGE_LENGTH)
  if (isOverClientReportLimit()) {
    logger.warn('Client error report dropped: over the per-minute limit', { message })
    return
  }
  const extraInfo =
    req.body?.extraInfo && typeof req.body.extraInfo === 'object' && !Array.isArray(req.body.extraInfo)
      ? req.body.extraInfo
      : {}
  // Spread first so client-provided keys can never override the trusted `frontend` marker.
  ErrorService.report(message, { ...extraInfo, frontend: true })
}

async function triggerFunction(req: WithAuth) {
  const user = req.auth!
  validateDebugAddress(user)

  const { functionName } = req.body

  if (FUNCTIONS_MAP[functionName]) {
    try {
      const result = await FUNCTIONS_MAP[functionName]()
      return { message: `Function '${functionName}' executed successfully.`, result }
    } catch (error) {
      throw new Error(`Error executing '${functionName}' function: ${error}`)
    }
  } else {
    throw new Error(`Function '${functionName}' not found.`)
  }
}

function invalidateCache(req: WithAuth) {
  const user = req.auth!
  validateDebugAddress(user)

  const { key } = req.query
  if (!key || typeof key !== 'string') {
    throw new Error(`Invalid cache key: ${key}`)
  }

  return CacheService.remove(key)
}
