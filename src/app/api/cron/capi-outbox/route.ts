import { NextRequest, NextResponse } from 'next/server'
import { processCapiOutbox } from '@/lib/meta-capi'
import { safeBearerCompare } from '@/lib/safe-bearer-compare'

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || !safeBearerCompare(req.headers.get('Authorization') || '', cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const result = await processCapiOutbox(50)
  return NextResponse.json(result)
}
