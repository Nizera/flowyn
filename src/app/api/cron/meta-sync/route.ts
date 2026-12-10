import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { getDecryptedToken } from '@/lib/meta-oauth'
import { syncAccountFull } from '@/lib/meta-sync'
import { parseSyncWindowDays } from '@/lib/meta-sync-window'
import {
  parseMetaRateLimitHeader,
  checkSyncBudget,
  checkAppLevelLimit,
  trackAdAccountUsage,
  APP_LEVEL_CALLS_LIMIT_PER_HOUR,
} from '@/lib/meta-rate-limit'
import { safeBearerCompare } from '@/lib/safe-bearer-compare'

export async function GET(req: NextRequest) {
  return handleSync(req)
}

export async function POST(req: NextRequest) {
  return handleSync(req)
}

async function handleSync(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const accountId = searchParams.get('account_id')
  // Default: sync incremental (últimos N dias; N = ?days= > env
  // META_SYNC_WINDOW_DAYS > 7). Reconciliação completa só explícita:
  // ?full=1 (ou ?reconcile=1), desde sync_from_date/created_at da conta.
  const fullSync =
    searchParams.get('full') === '1' || searchParams.get('reconcile') === '1'
  const windowDays = parseSyncWindowDays(searchParams.get('days')) ?? undefined

  const authHeader = req.headers.get('Authorization') || ''
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || !safeBearerCompare(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createAdminClient()

  // Cleanup old API usage records (>24h)
  await supabase
    .from('meta_api_usage')
    .delete()
    .lt('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())

  let query = supabase
    .from('ad_accounts')
    .select('*')
    .eq('is_active', true)
    .eq('sync_enabled', true)

  if (accountId) {
    query = query.eq('ad_account_id', accountId)
  }

  const { data: adAccounts, error: adAccountsError } = await query

  if (adAccountsError) {
    console.error('[Meta Sync Cron] Database error:', adAccountsError.message)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }

  if (!adAccounts || adAccounts.length === 0) {
    return NextResponse.json({ message: 'No enabled ad accounts to sync' })
  }

  // Check app-wide safety limit before starting
  const { allowed: appAllowed, appUsage } = await checkAppLevelLimit(supabase)
  if (!appAllowed) {
    return NextResponse.json({
      error: 'App-wide rate limit exceeded',
      app_usage: appUsage,
      app_max: APP_LEVEL_CALLS_LIMIT_PER_HOUR,
    }, { status: 429 })
  }

  const results: any[] = []
  let totalApiCalls = 0

  for (const account of adAccounts) {
    try {
      const accessToken = await getDecryptedToken(account.ad_account_id, account.user_id)
      if (!accessToken) {
        results.push({ account_id: account.ad_account_id, error: 'Token decryption failed' })
        continue
      }

      try {
        const syncResult = await syncAccountFull(
          supabase,
          account.user_id,
          account.ad_account_id,
          accessToken,
          fullSync
            ? { mode: 'full', syncFromDate: account.sync_from_date || account.created_at }
            : { mode: 'incremental', windowDays }
        )
        totalApiCalls += syncResult.totalApiCalls

        const budget = checkSyncBudget(parseMetaRateLimitHeader(syncResult.rateLimitHeader))
        await trackAdAccountUsage(account.user_id, account.ad_account_id, syncResult.totalApiCalls, syncResult.rateLimitHeader)

        // Token inválido não avança last_sync_at: o produtor precisa ver a
        // conta como parada até reconectar.
        if (!syncResult.tokenInvalid) {
          await supabase
            .from('ad_accounts')
            .update({ last_sync_at: new Date().toISOString() })
            .eq('id', account.id)
        }

        // No token inválido, meta-sync já gravou sync_logs com
        // status='token_invalid' + notificação in-app; não duplicar aqui.
        if (!syncResult.tokenInvalid) {
          await supabase.from('sync_logs').insert({
            user_id: account.user_id,
            ad_account_id: account.ad_account_id,
            sync_type: fullSync ? 'cron_full' : 'cron',
            status: syncResult.status,
            api_calls_made: syncResult.totalApiCalls,
            rows_synced: syncResult.totalRowsSynced,
            error_message: syncResult.errors.length > 0 ? syncResult.errors.join('; ') : null,
            completed_at: new Date().toISOString(),
          })
        }

        results.push({
          account_id: account.ad_account_id,
          account_name: account.ad_account_name,
          status: syncResult.status,
          error_code: syncResult.errorCode,
          window: syncResult.window,
          breakdowns: syncResult.breakdowns,
          rows_synced: syncResult.totalRowsSynced,
          api_calls: syncResult.totalApiCalls,
          errors: syncResult.errors.length > 0 ? syncResult.errors : undefined,
          meta_rate_limit: budget.tier !== 'unknown' ? {
            tier: budget.tier,
            throttle_percentage: budget.throttlePercentage,
          } : null,
        })

        if (!budget.allowed) {
          break
        }
      } catch (err) {
        console.error(`[Meta Sync Cron] Error syncing ${account.ad_account_id}:`, err)
        results.push({ account_id: account.ad_account_id, error: 'Sync failed' })
      }
    } catch (err) {
      console.error(`[Meta Sync Cron] Unexpected error for ${account.ad_account_id}:`, err)
      results.push({ account_id: account.ad_account_id, error: 'Unexpected error' })
    }
  }

  return NextResponse.json({
    success: true,
    sync_time: new Date().toISOString(),
    api_calls_made: totalApiCalls,
    accounts_synced: results.length,
    results,
  })
}
